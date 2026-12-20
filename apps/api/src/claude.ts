import Anthropic from "@anthropic-ai/sdk";
import { tracedClient } from "./tracing.ts";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  AnswerRefusedError,
  type CheckInput,
  type CheckResult,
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
  type FoldInput,
  type FoldResult,
  type LookingBack,
  type Searching,
  type Source,
  SEARCH_OFF_MESSAGE,
  deeperText,
  type KeyPointsResult,
  type QuizCheckItem,
  type QuizInput,
  type QuizVerdict,
  type LinkInput,
  type LinkResult,
  type TermsInput,
  type TermsResult,
  type SyllabusInput,
  type SyllabusResult,
  MAX_TOPICS,
} from "./provider.ts";
import { CHECK_SYSTEM, CheckSchema as AnswerCheckSchema } from "./answer-check.ts";
import type { ExamShape } from "./book.ts";
import { MAP_SYSTEM, MapSchema } from "./subject-map.ts";
import { CLAIM_CHECK_SYSTEM, ClaimCheckSchema, SPLIT_SYSTEM, ShapeSchema, SplitSchema, shapeSystem } from "./check-my-answer.ts";

/**
 * Claude through the official SDK. Credentials come from the environment:
 * ANTHROPIC_API_KEY in .env, or an `ant auth login` profile. Never from the browser.
 */
export class ClaudeProvider implements ChatProvider {
  readonly name = "claude" as const;
  readonly model: string;
  private readonly effort: Effort;
  /** Phase 1a (16 Dec): the cheaper model for simple jobs (Haiku). */
  readonly fastModel: string;
  /** R1a: traced in LangSmith when tracing is on (tracing.ts); the plain client otherwise. */
  private readonly client = tracedClient(new Anthropic());

  constructor(opts: { model: string; effort: Effort; fastModel?: string }) {
    this.model = opts.model;
    this.effort = opts.effort;
    this.fastModel = opts.fastModel ?? "claude-haiku-5-5";
  }

  async *streamAnswer(context: ChatContext, signal: AbortSignal): AsyncGenerator<string | LookingBack | Searching, AnswerResult> {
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

  /**
   * The answer, streamed. Long chats (13 Dec): with a lookup, Claude gets one tool, open_earlier_question; the app
   * runs it (at most lookup.max times per answer) and Claude carries on. Claude's whole reply, thinking included,
   * goes back unchanged each round. Tokens add up over the rounds.
   */
  private async *stream(context: ChatContext, signal: AbortSignal): AsyncGenerator<string | LookingBack | Searching, AnswerResult> {
    const lookup = context.lookup;
    const web = context.webSearch;
    const tools: Anthropic.Beta.BetaToolUnion[] = [];
    // Web search (13 Dec): Anthropic runs the search; at most web.max per answer (max_uses counts per request, so a
    // later request gets only the searches left). The basic version on purpose: the newer web_search_20260318 runs
    // searches from inside code ("dynamic filtering"), so no search blocks or citations come back for the sources
    // list (seen in the real check, 13 Dec).
    if (web) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: web.max });
    if (lookup) tools.push(...[{
          name: "open_earlier_question",
          description: "Opens an earlier question in this conversation and returns it with its full answer and the notes of side chats on it. Use it only when the notes so far are not enough to answer well.",
          input_schema: {
            type: "object" as const,
            properties: { question: { type: "integer", description: `The question number, one of: ${lookup.questions.join(", ")}.` } },
            required: ["question"],
          },
          eager_input_streaming: true,
        }]);
    const messages: Anthropic.Beta.BetaMessageParam[] = context.turns.map((t) => ({ role: t.role, content: t.content }));
    let used = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let model: string | null = null;
    let wrote = false;
    const queries: string[] = [];
    const sources: Source[] = [];
    let searchesLeft = web?.max ?? 0;
    let billedSearches = 0;
    const found: Source[] = [];
    // Lookups, plus a few resumes when the API pauses a long turn of searching ("pause_turn").
    // Phase 1a slice 4: book follow-ups go to the fast model (Haiku); everything else to the main model.
    const fast = context.tier === "fast";
    for (let round = 0; round <= (lookup?.max ?? 0) + 4; round++) {
      const stream = this.client.beta.messages.stream(
        {
          model: fast ? this.fastModel : this.model,
          max_tokens: 16000,
          system: context.system,
          messages,
          output_config: { effort: this.effort },
          ...(tools.length ? { tools: web ? withSearchesLeft(tools, searchesLeft) : tools } : {}),
          // If a safety check declines the request, the API retries it on a fallback model chosen by category.
          // Haiku has no server-side fallback, so the fast model goes without.
          ...(fast ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        },
        { signal },
      );
      let gap = wrote && round > 0;
      // Web search: the search words stream in as JSON; a text block's cited pages become [n] after its text.
      const searchInput = new Map<number, string>();
      let cites: number[] = [];
      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "server_tool_use" && event.content_block.name === "web_search") {
          searchInput.set(event.index, "");
          yield { search: "" };
        } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta" && searchInput.has(event.index)) {
          searchInput.set(event.index, searchInput.get(event.index)! + event.delta.partial_json);
        } else if (event.type === "content_block_delta" && event.delta.type === "citations_delta") {
          const c = event.delta.citation;
          if (c.type === "web_search_result_location") {
            let n = sources.findIndex((s) => s.url === c.url) + 1;
            if (n === 0) n = sources.push({ url: c.url, title: c.title ?? new URL(c.url).hostname });
            if (!cites.includes(n)) cites.push(n);
          }
        } else if (event.type === "content_block_stop") {
          if (searchInput.has(event.index)) {
            const query = SearchInput.safeParse(safeJson(searchInput.get(event.index)!)).data?.query ?? "";
            if (query) queries.push(query);
            searchesLeft -= 1;
            yield { search: query };
          } else if (cites.length) {
            yield cites.map((n) => ` [${n}]`).join("");
            cites = [];
          }
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          if (gap) {
            yield "\n\n";
            gap = false;
          }
          wrote = true;
          yield event.delta.text;
        }
      }
      const final = await stream.finalMessage();
      model = final.model;
      inputTokens += final.usage.input_tokens;
      outputTokens += final.usage.output_tokens;
      billedSearches += final.usage.server_tool_use?.web_search_requests ?? 0;
      for (const block of final.content) {
        if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const r of block.content) if (!found.some((s) => s.url === r.url)) found.push({ url: r.url, title: r.title || r.url });
        }
      }
      if (final.stop_reason === "refusal") {
        throw new AnswerRefusedError("Claude declined to answer this. Try asking it another way.");
      }
      if (final.stop_reason === "pause_turn") {
        // The API paused a long server-side turn (searching). Send its reply back unchanged; it carries on.
        messages.push({ role: "assistant", content: final.content as Anthropic.Beta.BetaContentBlockParam[] });
        continue;
      }
      if (final.stop_reason !== "tool_use" || !lookup) break;
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const block of final.content) {
        if (block.type !== "tool_use") continue;
        const asked = LookupInput.safeParse(block.input);
        if (!asked.success || !lookup.questions.includes(asked.data.question)) {
          results.push({ type: "tool_result", tool_use_id: block.id, is_error: true,
            content: `Give one question number from: ${lookup.questions.join(", ")}.` });
        } else if (used >= lookup.max) {
          results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: "No more lookups for this answer. Answer from what you have." });
        } else {
          used += 1;
          yield { lookup: asked.data.question };
          results.push({ type: "tool_result", tool_use_id: block.id, content: await lookup.open(asked.data.question) });
        }
      }
      messages.push({ role: "assistant", content: final.content as Anthropic.Beta.BetaContentBlockParam[] });
      messages.push({ role: "user", content: results });
    }
    // The API's own count is what is billed; if some search words weren't seen, they still count.
    while (queries.length < billedSearches) queries.push("(search words not shown)");
    // No page cited: list the pages the searches found (up to 5), so you can still check them.
    const listed = sources.length ? sources : found.slice(0, 5);
    return { model, inputTokens, outputTokens, ...(web ? { search: { queries, sources: listed } } : {}) };
  }

  /** Long chats (13 Dec): fold messages into the running note. Small: low effort, structured output. */
  async foldNote(input: FoldInput): Promise<FoldResult> {
    const prev = input.previous;
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 3000,
      output_config: { effort: "low", format: zodOutputFormat(FoldSchema) },
      system: [
        "You keep a learner's running notes on a long study conversation, so the teacher can still use what was said early on.",
        "You get the notes so far (if any) and the next part of the conversation. Return the updated notes, as note-making: short phrases, not prose.",
        "gist: one or two lines: what the conversation is about and where it has got to.",
        "points: up to 12 key points, each a short phrase or sentence: facts, explanations and decisions worth keeping. Keep earlier points unless the new part replaces them.",
        "exact: up to 15 names, numbers, terms, formulas, commands or the learner's own wording that must be kept exactly. Copy each word for word from the text; never rephrase. Keep the earlier ones.",
        "open: up to 5 questions raised but not answered yet.",
        prev?.edited ? "The learner edited the notes so far themself: keep their wording and everything they wrote." : "",
      ].filter(Boolean).join(" "),
      messages: [{ role: "user", content: foldText(input) }],
    });
    if (res.stop_reason === "refusal") throw new ShownError("Couldn't update the notes.");
    const out = res.parsed_output;
    const tidy = (xs: string[] | undefined, n: number) => (xs ?? []).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, n);
    return {
      gist: (out?.gist ?? "").replace(/\s+/g, " ").trim().slice(0, 600),
      points: tidy(out?.points, 12), exact: tidy(out?.exact, 15), open: tidy(out?.open, 5),
      model: res.model, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens,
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

  /**
   * Phase 1a slice 2 (16 Dec): the syllabus as units and topics, in its own order and words. One call, on the main
   * model (Sonnet): a wrong topic list costs the student more than the cent this call costs.
   */
  async syllabusTopics(input: SyllabusInput): Promise<SyllabusResult> {
    const { out, usage } = await this.parseWith(this.model, 8000, SyllabusSchema, [
      `You turn a student's syllabus for "${input.subject.slice(0, 80)}" into the list of topics they must study, in the syllabus's own order.`,
      "Group topics under their units (unit, chapter, module or paper headings). Use an empty unit name when the syllabus has none.",
      "Each topic is one thing that can be taught in one sitting: 2 to 10 words, in the syllabus's own words. Keep its technical terms exactly.",
      "When one line lists several separate topics, split them. Never invent topics that are not in the syllabus.",
      "Leave out everything that is not a topic: marks, hours, teaching methods, exam pattern, book lists, competency codes.",
    ].join(" "), input.text.slice(0, 30_000), "Couldn't make topics from this syllabus just now. Try again.");
    const clean = (t: string) => t.replace(/\s+/g, " ").trim();
    const topics = out.units
      .flatMap((u) => u.topics.map((t) => ({ unit: clean(u.unit).slice(0, 120) || null, title: clean(t).slice(0, 160) })))
      .filter((t) => t.title)
      .slice(0, MAX_TOPICS);
    if (topics.length === 0) throw new ShownError("No topics were found in this syllabus. Check the text and try again.");
    return { topics, ...usage };
  }

  /**
   * Phase 1a slice 2 (16 Dec): which pages teach each topic, from short page summaries. A simple job, so the fast
   * model (Haiku). The library sends pages in batches, so each call stays small.
   */
  async linkTopics(input: LinkInput): Promise<LinkResult> {
    const topics = input.topics.map((t) => `T${t.n}. ${t.unit ? `${t.unit}: ` : ""}${t.title}`).join("\n");
    const pages = input.pages.map((p) => `P${p.n} (${p.label}): ${p.digest}`).join("\n");
    const { out, usage } = await this.parseWith(this.fastModel, 4000, LinkSchema, [
      "You link a student's syllabus topics to the textbook pages that teach them.",
      "You get numbered topics (T1, T2...) and numbered pages (P1, P2...), each page as its headings and first lines.",
      "For each topic, list the numbers of the pages that teach it, best first, at most 8. A page can teach several topics.",
      "Give an empty list when no page teaches the topic. Only link a page when its headings or text are about the topic.",
      "Use the bare numbers: topic 3, pages [12, 13].",
    ].join(" "), `Topics:\n${topics}\n\nPages:\n${pages}`, "Couldn't link topics to pages just now. Try again.");
    const known = new Set(input.pages.map((p) => p.n));
    const links = out.links.map((l) => ({ topic: l.topic, pages: [...new Set(l.pages)].filter((n) => known.has(n)).slice(0, 8) }));
    return { links, ...usage };
  }

  /**
   * Answer check (19 Dec): Haiku says whether each cited sentence's pages support it. Structured outputs at low
   * effort (Haiku 5.5 rejects a non-default temperature), one retry: proposal 2026-12-19, Part A.
   */
  async checkAnswer(input: CheckInput): Promise<CheckResult> {
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { out, usage } = await this.parseWith(this.fastModel, 4000, AnswerCheckSchema, CHECK_SYSTEM, input.content, "Couldn't check this answer just now.");
        return { checks: out.checks, ...usage };
      } catch (err) {
        if (err instanceof ProviderSetupError) throw err;
        last = err;
      }
    }
    throw last;
  }

  /** R2 Check my answer: the answer's claims, with the student's own words for each. */
  async splitClaims(input: { question: string; answer: string }) {
    const { out, usage } = await this.parseWith(this.fastModel, 6000, SplitSchema, SPLIT_SYSTEM,
      `Exam question: ${input.question.slice(0, 1000)}\n\nThe student's answer:\n${input.answer}`, "Couldn't check your answer just now. Try again.");
    return { ...out, ...usage };
  }

  /** R2: each claim against its pages (reason before verdict, as in the answer check). One retry. */
  /** R5: a topic's main ideas and the links its pages state (Sonnet, once per topic). */
  async topicMap(input: { content: string }) {
    const { out, usage } = await this.parseWith(this.model, 12000, MapSchema, MAP_SYSTEM, input.content, "Couldn't read this topic's ideas just now. Try again.");
    return { ...out, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
  }

  async checkClaims(input: { content: string }) {
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { out, usage } = await this.parseWith(this.fastModel, 8000, ClaimCheckSchema, CLAIM_CHECK_SYSTEM, input.content, "Couldn't check your answer just now. Try again.");
        return { ...out, ...usage };
      } catch (err) {
        if (err instanceof ProviderSetupError) throw err;
        last = err;
      }
    }
    throw last;
  }

  /** R2: short feedback on the answer's shape for the subject's exam. */
  async answerShape(input: { question: string; answer: string; exam: ExamShape }) {
    const { out, usage } = await this.parseWith(this.fastModel, 1500, ShapeSchema, shapeSystem(input.exam),
      `Exam question: ${input.question.slice(0, 1000)}\n\nThe student's answer:\n${input.answer}`, "Couldn't check your answer just now. Try again.");
    return { ...out, ...usage };
  }

  /** Phase 1a slice 3: the textbook terms for a question, in any language, on the fast model. */
  async searchTerms(input: TermsInput): Promise<TermsResult> {
    const { out, usage } = await this.parseWith(this.fastModel, 2000, TermsSchema, [
      `A student studying ${input.subject.slice(0, 120)} from an English textbook asked a question.`,
      "The question may use everyday words, an Indian language, or a mix, in any script.",
      "List the English textbook terms a word search should look for: the exact technical names, common abbreviations",
      "with their full forms, and closely related terms. At most 12.",
    ].join(" "), input.question.slice(0, 2000), "Couldn't find textbook terms just now. Searched your words only.");
    return { terms: out.terms.map((t) => t.trim()).filter(Boolean).slice(0, 12), ...usage };
  }

  private async parseSmall<T extends z.ZodTypeAny>(schema: T, system: string, content: string, failure: string): Promise<z.infer<T>> {
    return (await this.parseWith(this.model, 1500, schema, system, content, failure)).out;
  }

  /** A small structured call on a chosen model, with its token use. */
  private async parseWith<T extends z.ZodTypeAny>(
    model: string, maxTokens: number, schema: T, system: string, content: string, failure: string,
  ): Promise<{ out: z.infer<T>; usage: { model: string; inputTokens: number; outputTokens: number } }> {
    try {
      const res = await this.client.messages.parse({
        model,
        max_tokens: maxTokens,
        output_config: { effort: "low", format: zodOutputFormat(schema) },
        system,
        messages: [{ role: "user", content }],
      });
      if (res.stop_reason === "refusal") throw new AnswerRefusedError("Claude declined this one.");
      if (!res.parsed_output) throw new ShownError(failure);
      return {
        out: res.parsed_output as z.infer<T>,
        usage: { model: res.model, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
      };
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

/** Phase 1a slice 2 (16 Dec). */
const SyllabusSchema = z.object({ units: z.array(z.object({ unit: z.string(), topics: z.array(z.string()) })) });
const LinkSchema = z.object({ links: z.array(z.object({ topic: z.number().int(), pages: z.array(z.number().int()) })) });
const TermsSchema = z.object({ terms: z.array(z.string()) });

const LookupInput = z.object({ question: z.number().int().min(1) });
const FoldSchema = z.object({ gist: z.string(), points: z.array(z.string()), exact: z.array(z.string()), open: z.array(z.string()) });

/** Long chats: the notes so far, then the messages to fold, as plain text. */
export function foldText(input: FoldInput): string {
  const p = input.previous;
  const notes = p
    ? [`Notes so far:`, `Gist: ${p.gist}`, "Key points:", ...p.points.map((x) => `- ${x}`), "Exact:", ...p.exact.map((x) => `- ${x}`), "Still open:", ...p.open.map((x) => `- ${x}`)].join("\n")
    : "No notes yet.";
  const talk = input.turns.map((t) => `${t.role === "user" ? "Learner" : "Teacher"}: ${t.content}`).join("\n\n");
  return `${notes}\n\nThe next part of the conversation (questions ${input.from} to ${input.to}):\n\n${talk.length > 60000 ? `${talk.slice(0, 60000)}\n…` : talk}`;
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
const SearchInput = z.object({ query: z.string() });

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Web search: max_uses counts per request, so a later request (after a lookup) gets only the searches left. */
function withSearchesLeft(tools: Anthropic.Beta.BetaToolUnion[], left: number): Anthropic.Beta.BetaToolUnion[] {
  return tools.map((t) => ("type" in t && t.type === "web_search_20250305" ? { ...t, max_uses: Math.max(left, 1) } : t));
}

function plainApiProblem(err: unknown): string | null {
  if (!(err instanceof Anthropic.APIError)) return null;
  if (/credit balance is too low/i.test(err.message)) {
    return "Your Claude Console account has no credits left. Add credits in Console → Plans & Billing, then ask again.";
  }
  if (err.status === 429) return "Too many requests to Claude just now. Wait a minute and ask again.";
  // Web search (13 Dec): the Claude Console can turn web search off for the account.
  if (err.status === 400 && /web.?search/i.test(err.message) && /(not enabled|disabled|not allowed|turned off|permission)/i.test(err.message)) {
    return SEARCH_OFF_MESSAGE;
  }
  if (err.status === 529 || err.status === 503) return "Claude is busy right now. Try again in a minute.";
  return null;
}
