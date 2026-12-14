import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  AnswerRefusedError,
  ProviderSetupError,
  ShownError,
  type AnswerResult,
  type ChatContext,
  type ChatName,
  type ChatProvider,
  type ChatTurn,
  type Effort,
  type KeyPointsInput,
  type DeeperNote,
  deeperText,
  type KeyPointsResult,
  type QuizCheckItem,
  type QuizInput,
  type QuizVerdict,
} from "./provider.ts";

/**
 * Claude through the official SDK. Credentials come from the environment:
 * ANTHROPIC_API_KEY in .env, or an `ant auth login` profile. Never from the browser.
 */
export class ClaudeProvider implements ChatProvider {
  readonly name = "claude" as const;
  readonly model: string;
  private readonly effort: Effort;
  private readonly client = new Anthropic();

  constructor(opts: { model: string; effort: Effort }) {
    this.model = opts.model;
    this.effort = opts.effort;
  }

  async *streamAnswer(context: ChatContext, signal: AbortSignal): AsyncGenerator<string, AnswerResult> {
    try {
      return yield* this.stream(context, signal);
    } catch (err) {
      if (isAuthProblem(err)) {
        throw new ProviderSetupError(
          "Claude is not signed in. Run `ant auth login` (or set ANTHROPIC_API_KEY in .env), then restart the server.",
        );
      }
      const shown = plainApiProblem(err);
      if (shown) throw new ShownError(shown);
      throw err;
    }
  }

  private async *stream(context: ChatContext, signal: AbortSignal): AsyncGenerator<string, AnswerResult> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: 16000,
        system: context.system,
        messages: context.turns,
        output_config: { effort: this.effort },
        // If a safety check declines the request, the API retries it on a fallback model chosen by category.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal },
    );

    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield event.delta.text;
      }
    }

    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      throw new AnswerRefusedError("Claude declined to answer this. Try asking it another way.");
    }
    return {
      model: final.model,
      inputTokens: final.usage.input_tokens,
      outputTokens: final.usage.output_tokens,
    };
  }

  /** 4a: one short call, low effort, plain JSON back. Any problem: the caller keeps the current name. */
  async nameChat(question: string, answer: string, topics: string[] = [], ownName?: string): Promise<ChatName> {
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 200,
      output_config: { effort: "low" },
      system: [
        "You name a learner's study notes.",
        'Reply with JSON only, like {"title": "AWS GenAI Developer Pro syllabus", "emoji": "🎓", "topic": "AWS"}.',
        "title: 3 to 6 words, plain words, no quotes, no full stop. emoji: one emoji that fits the topic.",
        "topic: the subject area in 1 to 3 words, broad enough to hold several chats (e.g. RAG, AWS networking, Statistics).",
        ownName ? `The learner named this chat "${ownName.slice(0, 120)}"; use it as a hint for the topic.` : "",
        topics.length > 0 ? `The learner's topics so far: ${topics.slice(0, 40).join("; ")}. Reuse one of these exactly when it fits.` : "",
      ].filter(Boolean).join(" "),
      messages: [{ role: "user", content: `Question: ${question.slice(0, 1000)}\n\nStart of the answer: ${answer.slice(0, 1500)}` }],
    });
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return parseChatName(text);
  }

  /**
   * Step 5 (F5): key points from the branch only, forced into { points, topic } by structured output
   * (the plan: no free-text parsing). One short call per click on "What I learned".
   */
  async keyPoints(input: KeyPointsInput): Promise<KeyPointsResult> {
    try {
      const res = await this.client.messages.parse({
        model: this.model,
        max_tokens: 2000,
        output_config: { effort: "low", format: zodOutputFormat(KeyPointsSchema) },
        system: keyPointsSystem(input.topics, Boolean(input.deeper?.length)),
        messages: [{ role: "user", content: branchTranscript(input) }],
      });
      if (res.stop_reason === "refusal") throw new AnswerRefusedError("Claude declined to make key points for this branch.");
      const out = res.parsed_output;
      const tidy = (xs: string[] | undefined, n: number) => (xs ?? []).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, n);
      const points = tidy(out?.points, input.deeper?.length ? 7 : 5);
      const topic = (out?.topic ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      if (points.length === 0) throw new ShownError("Couldn't make key points just now. Try again.");
      return {
        gist: (out?.gist ?? "").replace(/\s+/g, " ").trim().slice(0, 300), points,
        exact: tidy(out?.exact, 8), open: tidy(out?.open, 3), topic,
        model: res.model, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens,
      };
    } catch (err) {
      if (err instanceof ShownError || err instanceof AnswerRefusedError) throw err;
      if (isAuthProblem(err)) {
        throw new ProviderSetupError(
          "Claude is not signed in. Run `ant auth login` (or set ANTHROPIC_API_KEY in .env), then restart the server.",
        );
      }
      throw new ShownError(plainApiProblem(err) ?? "Couldn't make key points just now. Try again.");
    }
  }

  /** Bring back (12 Dec): what the side chat taught, 1 to 3 sentences. Small and cheap. */
  async bringBackDraft(input: { quote: string; turns: ChatTurn[]; deeper?: DeeperNote[] }): Promise<string> {
    const out = await this.parseSmall(DraftSchema, [
      "A learner had a short side conversation about some words they highlighted while studying.",
      "Write what they worked out, as a note for them to keep: 1 to 3 short sentences in plain words.",
      "Write the idea itself, not the conversation: never start with 'The learner' or 'We discussed'.",
      input.deeper?.length ? DEEPER_RULE : "",
    ].filter(Boolean).join(" "), branchTranscript({ quote: input.quote, turns: input.turns, topics: [], ...(input.deeper ? { deeper: input.deeper } : {}) }), "Couldn't draft it just now. Write it yourself, or try again.");
    const draft = out.summary.replace(/\s+/g, " ").trim().slice(0, 1200);
    if (!draft) throw new ShownError("Couldn't draft it just now. Write it yourself, or try again.");
    return draft;
  }

  /** B, Test me: three short questions. Small and cheap: low effort, a few hundred tokens. */
  async quiz(input: QuizInput): Promise<string[]> {
    const out = await this.parseSmall(QuizSchema, [
      "You test a learner on what they studied, from their revision notes and the side conversation behind them.",
      "Write exactly 3 short questions, one line each, in plain words.",
      "Each question checks understanding (why, how, what happens if), not word-for-word recall.",
      "Each can be answered in one or two sentences. Do not include the answers.",
    ].join("\n"), quizMaterial(input), "Couldn't make a test just now. Try again.");
    const questions = out.questions.map((q) => q.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 3);
    if (questions.length === 0) throw new ShownError("Couldn't make a test just now. Try again.");
    return questions;
  }

  /** B, Test me: one verdict and a short note per reply. */
  async checkQuiz(input: QuizInput, items: QuizCheckItem[]): Promise<QuizVerdict[]> {
    const replies = items.map((it, i) => `Question ${i + 1}: ${it.question}\nTheir reply: ${it.reply.trim() || "(no reply)"}`).join("\n\n");
    const out = await this.parseSmall(CheckSchema, [
      "You mark a learner's short replies against their own revision notes and the conversation behind them.",
      "For each question, in order, give a verdict: right, partly or wrong. Be fair: the idea matters, not the wording.",
      "Then a note of one or two short sentences in plain words: say what was right, and what to re-read if anything.",
      "Speak to the learner as 'you'. Never mention 'the notes' or 'the conversation'.",
    ].join("\n"), `${quizMaterial(input)}\n\n---\n\n${replies}`, "Couldn't check your answers just now. Try again.");
    return items.map((_, i) => out.results[i] ?? { verdict: "wrong" as const, note: "No mark came back for this one." });
  }

  private async parseSmall<T extends z.ZodTypeAny>(schema: T, system: string, content: string, failure: string): Promise<z.infer<T>> {
    try {
      const res = await this.client.messages.parse({
        model: this.model,
        max_tokens: 1500,
        output_config: { effort: "low", format: zodOutputFormat(schema) },
        system,
        messages: [{ role: "user", content }],
      });
      if (res.stop_reason === "refusal") throw new AnswerRefusedError("Claude declined this one.");
      if (!res.parsed_output) throw new ShownError(failure);
      return res.parsed_output as z.infer<T>;
    } catch (err) {
      if (err instanceof ShownError) throw err;
      if (isAuthProblem(err)) {
        throw new ProviderSetupError(
          "Claude is not signed in. Run `ant auth login` (or set ANTHROPIC_API_KEY in .env), then restart the server.",
        );
      }
      throw new ShownError(plainApiProblem(err) ?? failure);
    }
  }
}

const KeyPointsSchema = z.object({
  gist: z.string(), points: z.array(z.string()), exact: z.array(z.string()), open: z.array(z.string()), topic: z.string(),
});
/** Learning flows up (13 Dec): how Claude treats what deeper side chats taught. */
const DEEPER_RULE = "The learner also worked things out in deeper side chats, shown after the conversation under 'From deeper side chats'. Keep their main points and exact terms; don't drop them.";
const QuizSchema = z.object({ questions: z.array(z.string()) });
const DraftSchema = z.object({ summary: z.string() });
const CheckSchema = z.object({ results: z.array(z.object({ verdict: z.enum(["right", "partly", "wrong"]), note: z.string() })) });

function quizMaterial(input: QuizInput): string {
  return `Key points:\n${input.points.map((p) => `- ${p}`).join("\n")}\n\n${branchTranscript({ quote: input.quote, turns: input.turns, topics: [] })}`;
}

function keyPointsSystem(topics: string[], deeper: boolean): string {
  return [
    "You write revision notes for a learner, from a short side conversation they had while studying.",
    "gist: one line, under 25 words: what this was about and what the learner now understands.",
    `points: ${deeper ? "3 to 7" : "3 to 5"} key points. Each one is a short phrase or short sentence in plain words: a fact or idea worth remembering.`,
    "Write what was learned, not what was said: never start with 'The learner asked' or 'The conversation'.",
    "exact: up to 8 names, numbers, terms, formulas or commands that must be remembered exactly. Copy each one word for word from the text; never rephrase. Leave the list empty if there are none.",
    "open: up to 3 questions the conversation raised but did not answer. Leave the list empty if there are none.",
    deeper ? DEEPER_RULE : "",
    "Then a topic tag of 1 to 3 words, like 'RAG' or 'AWS certification'.",
    topics.length
      ? `Topics already in use: ${topics.join(", ")}. Reuse one of them when it fits; make a new one only if none does.`
      : "",
  ].filter(Boolean).join(" ");
}

/** The branch as plain text, newest part kept if it is long. */
export function branchTranscript(input: KeyPointsInput): string {
  const lines = [`They highlighted: «${input.quote.slice(0, 1500)}»`];
  for (const t of input.turns) lines.push(`${t.role === "user" ? "Learner" : "Teacher"}: ${t.content}`);
  const text = lines.join("\n\n");
  const talk = text.length > 40000 ? `${lines[0]}\n\n…\n\n${text.slice(-38000)}` : text;
  return input.deeper?.length ? `${talk}\n\nFrom deeper side chats:\n\n${deeperText(input.deeper)}` : talk;
}

export function parseChatName(text: string): ChatName {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("No JSON in the naming reply.");
  const parsed = JSON.parse(json) as { title?: unknown; emoji?: unknown; topic?: unknown };
  const title = typeof parsed.title === "string" ? parsed.title.replace(/\s+/g, " ").replace(/[."]+$/, "").trim() : "";
  const emoji = typeof parsed.emoji === "string" ? parsed.emoji.trim() : "";
  if (!title || title.length > 80 || !emoji || emoji.length > 16) throw new Error("Unusable naming reply.");
  const topic = typeof parsed.topic === "string" ? parsed.topic.replace(/\s+/g, " ").replace(/[."]+$/, "").trim() : "";
  return topic && topic.length <= 40 ? { title, emoji, topic } : { title, emoji };
}

function isAuthProblem(err: unknown): boolean {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return true;
  return err instanceof Error && /Could not resolve authentication/i.test(err.message);
}

/** Turns API problems the learner can act on into a plain message. Anything else stays a server-log error. */
function plainApiProblem(err: unknown): string | null {
  if (!(err instanceof Anthropic.APIError)) return null;
  if (/credit balance is too low/i.test(err.message)) {
    return "Your Claude Console account has no credits left. Add credits in Console → Plans & Billing, then ask again.";
  }
  if (err.status === 429) return "Too many requests to Claude just now. Wait a minute and ask again.";
  if (err.status === 529 || err.status === 503) return "Claude is busy right now. Try again in a minute.";
  return null;
}
