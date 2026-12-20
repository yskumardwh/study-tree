import { randomUUID } from "node:crypto";
import { ChatAnthropic } from "@langchain/anthropic";
import { MemorySaver } from "@langchain/langgraph";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import { createAgent, FakeToolCallingModel, humanInTheLoopMiddleware, modelCallLimitMiddleware, tool } from "langchain";
import { z } from "zod";
import { CoachStore, localDay, type TopicProgress } from "./coach-store.ts";
import { makePlan, type PlanInput, type StudyPlan } from "./study-plan.ts";

/**
 * R6 step 2 (20 Dec 2026): the exam coach, a LangGraph agent (LangChain's createAgent) with three tools:
 *   read_progress - the syllabus topics: learned or not, when, and why weak
 *   make_plan     - the plan maker (study-plan.ts): code lays out the days; the coach only chooses the ORDER
 *   save_plan     - saves the plan with the coach's words to the student; it PAUSES first (human in the loop):
 *                   the student approves it, or asks for a change, which goes back to the coach as a message
 * A run is limited to COACH_MODEL_CALLS model calls, and the coach stops for the day at COACH_DAILY_USD.
 * Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md (answers: Haiku, $0.10 a day, 60 minutes).
 */

/** v2 (20 Dec): with more than 6 topics left out, the note gives the number (the screen lists them); v1 asked for every name in under 120 words, which can't both be done for 23. */
export const COACH_VERSION = "v2";
export const COACH_DAILY_USD = 0.1;
export const COACH_MODEL_CALLS = 8;
export const DEFAULT_MINUTES = 60;

export const COACH_SYSTEM = [
  "You are an exam coach in a study app. You plan the student's study until their exam, using your tools.",
  "1. Call read_progress to see the syllabus topics, which are learned, and which are weak and why.",
  "2. Decide the order to learn the topics that are not started. Keep the syllabus order unless a topic the others build on should come first. If time is short, put the topics that matter most for the exam first: topics at the end of your order are the ones dropped when they don't fit.",
  "3. Call make_plan with the student's exam date, minutes per day and days off, and your order. The plan maker works out the days and the revision. Never work out dates yourself.",
  "4. Call save_plan with what you tell the student, in plain short sentences, under 120 words: how many study days, what comes first and why, which weak topics are revised early, and what did not fit: name every such topic if there are 6 or fewer, otherwise say how many (the student sees the full list with the plan). Say nothing that is not in the plan.",
  "The student approves the plan or asks for a change. For a change, call make_plan again with the change and save_plan again.",
].join("\n");

/** Dollars per token, input and output. */
export const COACH_PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1e-6, 0.5e-6],
  "claude-sonnet-5-5": [2e-6, 10e-6],
};

/**
 * The coach's model. Thinking off: the coach's work is short tool steps, and Haiku 5.5 thinks by default (in R4 its
 * thinking used the whole reply budget). Sonnet 5.5 refuses "disabled": "between_tools" is its way to turn it off.
 */
export function coachModel(model = "claude-haiku-5-5"): BaseChatModel {
  const thinking = model.startsWith("claude-sonnet-5-5") ? { type: "between_tools" } : { type: "disabled" };
  return new ChatAnthropic({ model, maxTokens: 1500, thinking: thinking as never });
}

export interface PlanRequest {
  examDate: string;
  minutesPerDay: number;
  daysOff: number[];
  /** Anything else the student says ("I'm weak in the heart chapter"). */
  note?: string;
}

export interface CoachTurn {
  runId: string;
  /** waiting: a plan is shown for approval; saved: approved and saved; ended: the coach stopped without a plan. */
  status: "waiting" | "saved" | "ended";
  draft: { input: PlanInput; plan: StudyPlan } | null;
  /** The coach's words to the student (with the plan, or why there is none). */
  message: string;
  usage: { inputTokens: number; outputTokens: number; usd: number; modelCalls: number };
}

export class CoachLimitError extends Error {}

/**
 * The coach with no Claude (PROVIDER=fake, tests and e2e): syllabus order, the student's own numbers, a fixed note.
 * Asked for a change, it makes the same plan again and says so.
 */
export function fakeCoachModel(request: PlanRequest): BaseChatModel {
  const make = { examDate: request.examDate, minutesPerDay: request.minutesPerDay, daysOff: request.daysOff, order: [] };
  return new FakeToolCallingModel({
    toolCalls: [
      [{ name: "read_progress", args: {}, id: "p" }],
      [{ name: "make_plan", args: make, id: "m1" }],
      [{ name: "save_plan", args: { summary: "Here is your plan, in syllabus order." }, id: "s1" }],
      [{ name: "make_plan", args: make, id: "m2" }],
      [{ name: "save_plan", args: { summary: "I made the plan again as you asked." }, id: "s2" }],
      [],
    ],
  }) as unknown as BaseChatModel;
}
export class CoachRunGone extends Error {}

interface Run {
  subjectId: string;
  agent: ReturnType<typeof createAgent>;
  draft: { input: PlanInput; plan: StudyPlan } | null;
  counted: Set<string>;
}

export interface CoachDeps {
  store: CoachStore;
  /** Made for each plan (the fake coach scripts its steps from the request). */
  model: (request: PlanRequest) => BaseChatModel;
  modelName: string;
  /** Dollars per input and output token. */
  prices: [number, number];
  today?: () => string;
  dailyUsd?: number;
}

const textOf = (m: BaseMessage | undefined): string => {
  if (!m) return "";
  const c = m.content as unknown;
  if (typeof c === "string") return c;
  return Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : (p as { text?: string }).text ?? "")).join("") : "";
};

/** The note LangChain's model-call limit adds when it stops the coach: not a model call, and not for the student. */
const isLimitNote = (m: BaseMessage): boolean => textOf(m).startsWith("Model call limits exceeded");

/** What make_plan tells the coach: short, so the coach's next step doesn't reread the whole plan. */
export function planReport(plan: StudyPlan, topics: TopicProgress[]): string {
  const news = plan.days.flatMap((d) => d.items.filter((x) => x.kind === "new").map((x) => ({ date: d.date, title: (x as { title: string }).title })));
  const revisions = plan.days.reduce((n, d) => n + d.items.filter((x) => x.kind === "revise").length, 0);
  const weakEarly = plan.days.slice(0, 2).flatMap((d) => d.items.filter((x) => x.kind === "revise" && topics.find((t) => t.id === x.topicId)?.weak).map((x) => (x as { title: string }).title));
  return [
    `${plan.days.length} study days, ${plan.days[0]?.date ?? "-"} to ${plan.days.at(-1)?.date ?? "-"}${plan.bufferFrom ? `; past papers and weakest topics from ${plan.bufferFrom}` : ""}.`,
    `New topics planned: ${news.length} (first: ${news.slice(0, 3).map((n) => `${n.title} on ${n.date}`).join(", ") || "none"}).`,
    `Revision sessions: ${revisions}. Weak topics revised in the first two days: ${[...new Set(weakEarly)].join(", ") || "none"}.`,
    `Did not fit: ${plan.dropped.map((d) => d.title).join(", ") || "nothing"}.`,
    ...plan.notes,
  ].join("\n");
}

/**
 * The approval pause on save_plan and the model-call limit. Called through a loose type: LangChain 1.6's middleware
 * types don't compile under this app's exactOptionalPropertyTypes; the coach tests run both for real.
 */
function coachMiddleware(): unknown[] {
  const loose = <T>(f: T) => f as unknown as (config: unknown) => unknown;
  return [
    loose(humanInTheLoopMiddleware)({ interruptOn: { save_plan: { allowedDecisions: ["approve", "reject"], description: "The student checks the plan before it is saved." } } }),
    loose(modelCallLimitMiddleware)({ runLimit: COACH_MODEL_CALLS, exitBehavior: "end" }),
  ];
}

export class Coach {
  private readonly runs = new Map<string, Run>();
  private readonly checkpointer = new MemorySaver();

  constructor(private readonly deps: CoachDeps) {}

  private today(): string {
    return this.deps.today?.() ?? localDay(new Date());
  }

  private async checkLimit(): Promise<void> {
    const limit = this.deps.dailyUsd ?? COACH_DAILY_USD;
    if ((await this.deps.store.spent(this.today())) >= limit) throw new CoachLimitError(`The coach has used today's limit ($${limit.toFixed(2)}). Try again tomorrow.`);
  }

  private build(subjectId: string, run: Partial<Run>, request: PlanRequest): Run["agent"] {
    const { store } = this.deps;
    const readProgress = tool(
      async () => {
        const topics = await store.progress(subjectId);
        return JSON.stringify(topics.map((t) => ({ id: t.id, title: t.title, unit: t.unit, status: t.status, learnedOn: t.learnedOn ?? null, weakBecause: t.weakBecause })));
      },
      { name: "read_progress", description: "The subject's syllabus topics in syllabus order: id, title, unit, status (not_started, taught, checked, revised), when first learned, and why a topic is weak.", schema: z.object({}) },
    );
    const plan = tool(
      async (args: { examDate: string; minutesPerDay: number; daysOff: number[]; order: string[] }) => {
        const topics = await store.progress(subjectId);
        const byId = new Map(topics.map((t) => [t.id, t]));
        // The coach's order first; any topic it left out keeps its syllabus place after them, so none is lost.
        const ordered = [...new Set(args.order.filter((id) => byId.has(id)))].map((id) => byId.get(id)!);
        for (const t of topics) if (!ordered.includes(t)) ordered.push(t);
        const input: PlanInput = { today: this.today(), examDate: args.examDate, minutesPerDay: args.minutesPerDay, daysOff: args.daysOff, topics: ordered };
        try {
          const made = makePlan(input);
          run.draft = { input, plan: made };
          return planReport(made, topics);
        } catch (e) {
          return `The plan could not be made: ${(e as Error).message}`;
        }
      },
      {
        name: "make_plan",
        description: "Make the day-by-day plan. Give the exam date, minutes per day and days off from the student, and the order to learn the not-started topics (topic ids, most important first). Returns a short report of the plan.",
        schema: z.object({
          examDate: z.string().describe("YYYY-MM-DD"),
          minutesPerDay: z.number().int().min(10).max(600),
          daysOff: z.array(z.number().int().min(0).max(6)).describe("Weekdays with no study: 0 Sunday … 6 Saturday."),
          order: z.array(z.string()).describe("Topic ids in the order to learn them."),
        }),
      },
    );
    const save = tool(
      async (args: { summary: string }) => {
        if (!run.draft) return "There is no plan to save: call make_plan first.";
        await store.savePlan({
          subjectId,
          examDate: run.draft.input.examDate,
          minutesPerDay: run.draft.input.minutesPerDay,
          daysOff: run.draft.input.daysOff ?? [],
          plan: run.draft.plan,
          summary: args.summary,
          model: this.deps.modelName,
        });
        return "Saved. The student has the plan.";
      },
      {
        name: "save_plan",
        description: "Save the plan made last, with what you tell the student about it. The student sees the plan and your words first, and approves or asks for a change.",
        schema: z.object({ summary: z.string().describe("Your words to the student: plain short sentences, under 120 words.") }),
      },
    );
    return createAgent({
      model: this.deps.model(request),
      tools: [readProgress, plan, save],
      systemPrompt: COACH_SYSTEM,
      checkpointer: this.checkpointer,
      middleware: coachMiddleware() as never,
    });
  }

  /** Start planning: the coach reads the progress, makes a plan, and stops for the student's approval. */
  async start(subjectId: string, request: PlanRequest): Promise<CoachTurn> {
    await this.checkLimit();
    const runId = randomUUID();
    const run: Partial<Run> = { subjectId, draft: null, counted: new Set() };
    run.agent = this.build(subjectId, run, request);
    this.runs.set(runId, run as Run);
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const ask = [
      `Today is ${this.today()}. My exam is on ${request.examDate}.`,
      `I can study ${request.minutesPerDay} minutes a day.`,
      request.daysOff.length ? `Days off: ${request.daysOff.map((d) => days[d]).join(", ")} (${request.daysOff.join(", ")}).` : "No days off.",
      request.note?.trim() ? `Also: ${request.note.trim()}` : "",
      "Please plan my study.",
    ].filter(Boolean).join(" ");
    return this.step(runId, { messages: [{ role: "user", content: ask }] });
  }

  /** The student's answer to a plan: approve it, or ask for a change in their own words. */
  async answer(runId: string, decision: { approve: true } | { change: string }): Promise<CoachTurn> {
    if (!this.runs.has(runId)) throw new CoachRunGone("This plan is no longer open. Make a new one.");
    await this.checkLimit();
    const resume = "approve" in decision ? { decisions: [{ type: "approve" }] } : { decisions: [{ type: "reject", message: `The student wants a change: ${decision.change}` }] };
    return this.step(runId, new Command({ resume }));
  }

  private async step(runId: string, input: unknown): Promise<CoachTurn> {
    const run = this.runs.get(runId)!;
    type Out = { messages: BaseMessage[]; __interrupt__?: { value: { actionRequests: { name: string; args: { summary?: string } }[] } }[] };
    const invoke = async (x: unknown) => (await run.agent.invoke(x as never, { configurable: { thread_id: runId }, recursionLimit: 100 /* graph steps: each model call also passes through the middleware */ })) as Out;
    let out = await invoke(input);
    // The pause comes before save_plan runs, so its own check can't stop a save with no plan: a coach that asks for
    // approval without calling make_plan (Haiku did, once in the eval, describing a plan it made up) is sent back.
    for (let tries = 0; tries < 2 && out.__interrupt__?.length && !run.draft; tries++) {
      out = await invoke(new Command({ resume: { decisions: [{ type: "reject", message: "There is no plan yet. Call make_plan first, then save_plan." }] } }));
    }
    // Usage of the model calls made in this step only.
    let inputTokens = 0;
    let outputTokens = 0;
    let modelCalls = 0;
    for (const m of out.messages) {
      if (m.getType() !== "ai" || run.counted.has(m.id ?? "") || isLimitNote(m)) continue;
      run.counted.add(m.id ?? randomUUID());
      const u = (m as unknown as { usage_metadata?: { input_tokens?: number; output_tokens?: number } }).usage_metadata;
      inputTokens += u?.input_tokens ?? 0;
      outputTokens += u?.output_tokens ?? 0;
      modelCalls++;
    }
    const usd = inputTokens * this.deps.prices[0] + outputTokens * this.deps.prices[1];
    if (inputTokens || outputTokens) await this.deps.store.addSpend(this.today(), inputTokens, outputTokens, usd);
    const usage = { inputTokens, outputTokens, usd, modelCalls };

    const waiting = run.draft ? out.__interrupt__?.[0]?.value.actionRequests.find((a) => a.name === "save_plan") : undefined;
    if (waiting) return { runId, status: "waiting", draft: run.draft, message: waiting.args.summary ?? "", usage };
    const saved = out.messages.some((m) => m.getType() === "tool" && textOf(m).startsWith("Saved."));
    if (saved) this.runs.delete(runId);
    const last = [...out.messages].reverse().find((m) => m.getType() === "ai" && textOf(m).trim());
    const message = last && isLimitNote(last) ? "The coach stopped before it finished a plan. Please try again." : textOf(last);
    return { runId, status: saved ? "saved" : "ended", draft: run.draft, message, usage };
  }
}
