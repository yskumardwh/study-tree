import type { MyAnswerModel } from "./check-my-answer.ts";
import type { TopicMapOut } from "./subject-map.ts";
import type { ExamShape } from "./book.ts";
import type { ProviderName } from "@study-tree/contracts";

/**
 * The only door to an AI model. The app never calls a provider SDK directly,
 * so Claude, OpenAI, bring-your-own-key or "Sign in with ChatGPT" can be added
 * later without touching the rest of the code (proposal 3d).
 */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatContext {
  system: string;
  turns: ChatTurn[];
  /** Long chats (13 Dec): Claude may open earlier questions (the index lists them). */
  lookup?: Lookup;
  /** Web search (13 Dec): Claude may search the web, at most max times in this answer. */
  webSearch?: { max: number };
  /** Phase 1a slice 4 (16 Dec): "fast" answers on the fast model (Haiku); otherwise the main model (Sonnet). */
  tier?: "fast" | "main";
  /** Phase 1a slice 4: the labels of the book pages in the system prompt, which the answer cites. */
  bookLabels?: string[];
  /** Phase 1a slice 5: exam practice, shaped by the subject's exam (the rules are in the system prompt). */
  exam?: { kind: "university" | "competitive"; numericals: boolean };
}

/** Web search: a signal in the answer stream: Claude is searching ("" while the search words are still coming). */
export interface Searching {
  search: string;
}

/** Web search: one page an answer cites. The answer text carries its number, like [1]. */
export interface Source {
  url: string;
  title: string;
}

/** Long chats: the "open an earlier question" tool, run by the app. */
export interface Lookup {
  /** Question numbers that can be opened. */
  questions: number[];
  /** At most this many per answer. */
  max: number;
  /** The question, its answer and its side chats' notes, as text. */
  open(question: number): Promise<string>;
}

/** Long chats: a signal in the answer stream (not text): Claude is opening an earlier question. */
export interface LookingBack {
  lookup: number;
}

/** Long chats: what a fold gets: the note so far (maybe edited by you) and the messages to fold into it. */
export interface FoldInput {
  previous: { gist: string; points: string[]; exact: string[]; open: string[]; edited: boolean } | null;
  turns: ChatTurn[];
  /** Question numbers the new messages cover. */
  from: number;
  to: number;
}

export interface FoldResult {
  gist: string;
  points: string[];
  exact: string[];
  open: string[];
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface AnswerResult {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Web search (13 Dec): what was searched and the pages cited; absent when search was off. */
  search?: { queries: string[]; sources: Source[] };
}

/** 4a: a short name and an emoji for a chat. */
export interface ChatName {
  title: string;
  emoji: string;
  /** Topics dashboard (13 Dec): a short topic, reusing one of yours when it fits. */
  topic?: string;
}

/** Step 5 (F5): what Claude gets to make key points from: only the branch. */
export interface KeyPointsInput {
  /** The words you highlighted. */
  quote: string;
  /** The branch's questions and answers, in order. */
  turns: ChatTurn[];
  /** Topics already in use, so the suggestion reuses one when it fits. */
  topics: string[];
  /** Learning flows up (13 Dec): what deeper side chats taught, brought back into this one or in their own notes. */
  deeper?: DeeperNote[];
}

/** Learning flows up (13 Dec): one deeper side chat's learning, as plain text. */
export interface DeeperNote {
  threadId: string;
  title: string;
  text: string;
}

/** Deeper side chats' learning as plain text: what Claude reads, and the source for the Exact check. */
export function deeperText(deeper: DeeperNote[]): string {
  return deeper.map((d) => `«${d.title}»\n${d.text.slice(0, 3000)}`).join("\n\n");
}

export interface KeyPointsResult {
  /** Notes (13 Dec): one line on what the side chat was about. */
  gist: string;
  points: string[];
  /** Names, numbers and terms, word for word (checked by the app afterwards). */
  exact: string[];
  /** Questions the side chat raised but didn't answer. */
  open: string[];
  topic: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** B, Test me: what Claude gets to ask from, and to check replies against. */
export interface QuizInput {
  quote: string;
  points: string[];
  turns: ChatTurn[];
}

export interface QuizCheckItem {
  question: string;
  reply: string;
}

export interface QuizVerdict {
  verdict: "right" | "partly" | "wrong";
  /** One or two plain sentences: what was right, what to re-read. */
  note: string;
}

/** An error whose message is safe and useful to show to the learner as it is. */
export class ShownError extends Error {}
/** The AI declined to answer. */
export class AnswerRefusedError extends ShownError {}
/** The provider is not set up (no sign-in, bad key). */
export class ProviderSetupError extends ShownError {}

export interface ChatProvider {
  readonly name: ProviderName;
  readonly model: string | null;
  /** Yields text pieces as they arrive; returns token usage when finished. */
  streamAnswer(context: ChatContext, signal: AbortSignal): AsyncGenerator<string | LookingBack | Searching, AnswerResult>;
  /** Long chats (13 Dec): fold messages that left the window into the running note (one small call). */
  foldNote(input: FoldInput): Promise<FoldResult>;
  keyPoints(input: KeyPointsInput): Promise<KeyPointsResult>;
  /** B: three short questions on the branch (one small call). */
  quiz(input: QuizInput): Promise<string[]>;
  /** B: your replies, checked (one small call). */
  checkQuiz(input: QuizInput, items: QuizCheckItem[]): Promise<QuizVerdict[]>;
  /** Bring back (12 Dec): a 1 to 3 sentence draft of what a side chat taught (one small call). */
  bringBackDraft(input: { quote: string; turns: ChatTurn[]; deeper?: DeeperNote[] }): Promise<string>;
  /** One short call per chat, after its first real answer (UI pass 2, 4a). */
  /** ownName: the name you gave the chat, a hint for the topic (13 Dec). */
  nameChat(question: string, answer: string, topics?: string[], ownName?: string): Promise<ChatName>;
  /** Phase 1a slice 2 (16 Dec): a syllabus turned into units and topics (one Sonnet call). */
  syllabusTopics(input: SyllabusInput): Promise<SyllabusResult>;
  /** Phase 1a slice 2 (16 Dec): which pages teach each topic (Haiku, one call per batch of pages). */
  linkTopics(input: LinkInput): Promise<LinkResult>;
  /** Phase 1a slice 3 (16 Dec): a question in the textbook's terms, to help word search. Haiku; about 0.007 cents. */
  searchTerms(input: TermsInput): Promise<TermsResult>;
  /** Answer check (19 Dec): does each numbered sentence's cited page support it? On the fast model. */
  checkAnswer(input: CheckInput): Promise<CheckResult>;
  /** R2 Check my answer (19 Dec): the answer's claims, each claim against its pages, and the answer's shape. Fast model. */
  splitClaims: MyAnswerModel["splitClaims"];
  checkClaims: MyAnswerModel["checkClaims"];
  answerShape: MyAnswerModel["answerShape"];
  /** R5: a topic's main ideas and the links its pages state (Sonnet, once per topic). */
  topicMap(input: { content: string }): Promise<TopicMapOut & { inputTokens: number; outputTokens: number }>;
}

/** Answer check (19 Dec): the pages and numbered sentences, as checkContent in answer-check.ts writes them. */
export interface CheckInput {
  content: string;
}
export interface CheckResult {
  checks: { n: number; verdict: "yes" | "partly" | "no"; reason: string }[];
  model: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** Phase 1a slice 2 (16 Dec). */
export interface SyllabusInput {
  subject: string;
  text: string;
}
export interface SyllabusResult {
  topics: { unit: string | null; title: string }[];
  model: string | null;
  inputTokens: number;
  outputTokens: number;
}
/** Topics by number; pages by a number the library gives each page, with a short summary (headings, first lines). */
export interface TermsInput {
  subject: string;
  question: string;
}

export interface TermsResult {
  terms: string[];
  model: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** Fake textbook terms for everyday words, so tests can show the rewrite helping. */
const FAKE_TERMS: [RegExp, string[]][] = [
  [/lub|dub|heart sound/i, ["heart sounds", "valve closure", "S1", "S2"]],
  [/start on its own|pacemaker|beat by itself/i, ["sinoatrial node", "pacemaker cells", "autorhythmicity"]],
  [/push out|pumps? out|one beat/i, ["stroke volume", "cardiac output"]],
  [/stop bleeding|cut/i, ["hemostasis", "platelet plug", "coagulation"]],
];

export interface LinkInput {
  topics: { n: number; unit: string | null; title: string }[];
  pages: { n: number; label: string; digest: string }[];
}
export interface LinkResult {
  links: { topic: number; pages: number[] }[];
  model: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** The most topics kept from one syllabus. */
export const MAX_TOPICS = 300;
/** Heading lines that start a unit in a syllabus, for the fake provider. */
const UNIT_LINE = /^(unit|chapter|module|part|section|block)\b/i;

/** Fixed answers: free, instant and the same every run. Used by tests and when PROVIDER=fake. */
export class FakeProvider implements ChatProvider {
  readonly name = "fake" as const;
  readonly model = null;

  private readonly failedOnce = new Set<string>();

  constructor(private readonly delayMs = 0) {}

  async *streamAnswer(context: ChatContext, signal: AbortSignal): AsyncGenerator<string | LookingBack | Searching, AnswerResult> {
    const last = context.turns.at(-1)?.content ?? "";
    // Web search test hooks: "[search]" searches once and cites two made-up pages; "[search-many]" tries 5 searches
    // (only max run); "[search-account-off]" fails as when web search is turned off for the Claude account.
    let cited = "";
    let search: AnswerResult["search"];
    if (context.webSearch) {
      search = { queries: [], sources: [] };
      if (last.includes("[search-account-off]")) throw new ShownError(SEARCH_OFF_MESSAGE);
      const times = last.includes("[search-many]") ? 5 : last.includes("[search]") ? 1 : 0;
      for (let i = 0; i < Math.min(times, context.webSearch.max); i++) {
        yield { search: "" };
        if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs * 10));
        const query = `fake search ${i + 1}`;
        search.queries.push(query);
        yield { search: query };
      }
      if (times > 0) {
        search.sources.push({ url: "https://example.com/fake-source-one", title: "Fake source one" });
        search.sources.push({ url: "https://example.org/fake-source-two", title: "Fake source two" });
        cited = " As the first page says [1], and the second [2].";
      }
    } else if (last.includes("[search]")) {
      cited = " [search off]";
    }
    if (last.includes("[saw-about]")) cited += context.system.includes("The learner says about themself") ? " [about sent]" : " [about not sent]";
    // Long chats test hooks: "[lookup:N]" opens question N; "[lookup-many]" tries to open 5 (only MAX are allowed);
    // "[saw-notes]" says whether the running note reached Claude.
    let looked = "";
    const wanted = /\[lookup:(\d+)\]/.exec(last) ? [Number(/\[lookup:(\d+)\]/.exec(last)![1])] : last.includes("[lookup-many]") ? [1, 2, 3, 4, 5] : [];
    if (wanted.length && context.lookup) {
      let used = 0;
      for (const n of wanted) {
        if (used >= context.lookup.max) {
          looked += " (no more lookups)";
          break;
        }
        used += 1;
        yield { lookup: n };
        const text = await context.lookup.open(n);
        looked += ` [opened Q${n}: ${text.replace(/\s+/g, " ").slice(0, 80)}]`;
      }
    }
    if (last.includes("[saw-notes]")) {
      const m = /covers? questions 1 to (\d+)/.exec(context.system);
      looked += m ? ` [notes cover 1 to ${m[1]}]` : " [no notes]";
    }
    // Test hook: a question containing "[fail-once]" fails the first time, like a network or credit error.
    if (last.includes("[fail-once]") && !this.failedOnce.has(last)) {
      this.failedOnce.add(last);
      throw new ShownError("Fake failure (fail-once). Try again.");
    }
    // Phase 1a slice 5: exam practice in the shape of the subject's exam.
    if (context.exam) cited += fakeExam(context.exam, context.bookLabels?.[0] ?? "no page");
    // Phase 1a slice 4: a book answer cites its pages by label, or says nothing was found in the material.
    if (context.bookLabels) {
      cited += context.bookLabels.length
        ? ` From your books: ${context.bookLabels.map((l) => `[${l}]`).join(" ")}.`
        : " Not in your material.";
    }
    const words = `Fake answer to: ${last}${looked}${cited}${fakeExtras(last)}`.split(" ");
    for (const [i, word] of words.entries()) {
      if (signal.aborted) break;
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      yield i === 0 ? word : ` ${word}`;
    }
    // Made-up counts (model "fake", no price), so the cost meter has something to show in tests.
    const input = 50 + Math.ceil(context.turns.reduce((n, t) => n + t.content.length, 0) / 4);
    // The fast tier reports its own fake model, so tests can see which model answered.
    return { model: context.tier === "fast" ? "fake-fast" : "fake", inputTokens: input, outputTokens: words.length * 2, ...(search ? { search } : {}) };
  }

  async nameChat(question: string, _answer?: string, topics: string[] = [], ownName?: string): Promise<ChatName> {
    // Test hook: "[name-fails]" behaves like a naming call that went wrong.
    if (question.includes("[name-fails]")) throw new Error("Fake naming failure.");
    const words = question.replace(/\[[^\]]*\]/g, "").trim().split(/\s+/);
    // Topics (13 Dec): "[topic:X]" picks the topic; otherwise an existing topic named in the question, else its first word.
    const hook = question.match(/\[topic:([^\]]+)\]/)?.[1];
    // With your own chat name, only the name is looked at: it is the stronger hint (and keeps tests independent).
    const about = (ownName ?? question).toLowerCase();
    const reused = topics.find((t) => about.includes(t.toLowerCase()));
    const first = (ownName ? ownName.trim().split(/\s+/)[0] : words[0]) || "Study";
    return { title: words.slice(0, 6).join(" "), emoji: "🌱", topic: hook ?? reused ?? first.charAt(0).toUpperCase() + first.slice(1) };
  }

  /**
   * Phase 1a slice 2: each line of the syllabus is a topic, and a line starting "Unit", "Chapter" or "Module" starts
   * a unit. Test hook: "[syllabus-fails]" behaves like a call that went wrong.
   */
  async syllabusTopics(input: SyllabusInput): Promise<SyllabusResult> {
    if (input.text.includes("[syllabus-fails]")) throw new ShownError("Couldn't make topics from this syllabus just now. Try again.");
    const topics: SyllabusResult["topics"] = [];
    let unit: string | null = null;
    for (const raw of input.text.split(/\r?\n/)) {
      const line = raw.replace(/\s+/g, " ").trim();
      if (!line) continue;
      if (UNIT_LINE.test(line)) {
        unit = line.slice(0, 120);
        continue;
      }
      const title = line.replace(/^[\d.)•*\-\s]+/, "").trim().slice(0, 160);
      if (title) topics.push({ unit, title });
    }
    if (topics.length === 0) throw new ShownError("No topics were found in this syllabus. Check the text and try again.");
    return { topics: topics.slice(0, MAX_TOPICS), model: null, inputTokens: 0, outputTokens: 0 };
  }

  /** Phase 1a slice 2: a page teaches a topic when its summary has one of the topic's longer words (up to 5 pages). */
  /** Fake check: every sentence supported, except one containing "[check-no]"; "[check-fails]" fails the check. */
  async checkAnswer(input: CheckInput): Promise<CheckResult> {
    if (input.content.includes("[check-fails]")) throw new ShownError("Couldn't check this answer just now.");
    const list = input.content.split("Sentences to check:\n")[1] ?? "";
    const checks = list.split("\n").filter(Boolean).map((line) => {
      const n = Number(line.slice(0, line.indexOf(".")));
      const no = line.includes("[check-no]");
      return { n, verdict: no ? ("no" as const) : ("yes" as const), reason: no ? "The cited page doesn't say this." : "Supported." };
    });
    return { checks, model: null, inputTokens: 0, outputTokens: 0 };
  }

  /** Fake R2 split: each sentence is a claim, its own quote. "[split-fails]" fails. */
  async splitClaims(input: { question: string; answer: string }) {
    if (input.answer.includes("[split-fails]")) throw new ShownError("Couldn't check your answer just now. Try again.");
    const claims = input.answer.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => /[a-z]/i.test(s) && !s.startsWith("#")).map((s) => ({ quote: s, claim: s.replace(/\.$/, "") }));
    return { claims, model: null, inputTokens: 0, outputTokens: 0 };
  }

  /**
   * Fake R5 topic map: four ideas from the first page's long words, and one book link whose words are the page's first
   * sentence (so it passes the "on its page" rule).
   */
  async topicMap(input: { content: string }) {
    const m = /\[([^\]]+)\]\n([\s\S]*?)(?:\n\n---|$)/.exec(input.content);
    const label = m?.[1] ?? "";
    const text = m?.[2] ?? "";
    const words = [...new Set((text.match(/[A-Za-z]{6,}/g) ?? []).map((w) => w.toLowerCase()))].slice(0, 4);
    const ideas = words.map((w) => ({ name: w.charAt(0).toUpperCase() + w.slice(1), meaning: `Fake meaning of ${w}.`, page: label }));
    const first = (text.split(/(?<=[.!?])\s+/)[0] ?? "").trim();
    const links = ideas.length >= 2 && first ? [{ from: ideas[0]!.name, type: "is part of" as const, to: ideas[1]!.name, book_words: first, page: label }] : [];
    return { ideas, links, inputTokens: 0, outputTokens: 0 };
  }

  /**
   * Fake R2 check: "[contradicts]" contradicts, "[outside]" is not in the book, anything else is supported by its first
   * page. R5 links (no markers in idea names): "decreases" contradicts, "contrasts with" is not in the book.
   */
  async checkClaims(input: { content: string }) {
    const list = input.content.split("Claims to check:\n")[1] ?? "";
    const checks = [...list.matchAll(/^(\d+)\. (.*)\n(?: {3}Student's words: .*\n)? {3}Check against: \[([^\]]+)\]/gm)].map((m) => {
      const claim = m[2]!;
      const verdict =
        claim.includes("[contradicts]") || / decreases /.test(claim)
          ? ("contradicts" as const)
          : claim.includes("[outside]") || / contrasts with /.test(claim)
            ? ("not in book" as const)
            : ("supported" as const);
      return { n: Number(m[1]), reason: `Fake: ${verdict}.`, verdict, page: verdict === "not in book" ? "" : m[3]!, book_words: verdict === "not in book" ? "" : "Fake book words." };
    });
    return { checks, model: null, inputTokens: 0, outputTokens: 0 };
  }

  /** Fake R2 shape feedback, naming the exam kind. */
  async answerShape(input: { question: string; answer: string; exam: ExamShape }) {
    return { points: [`Fake shape feedback for a ${input.exam.kind} exam.`, "Add a conclusion."], model: null, inputTokens: 0, outputTokens: 0 };
  }

  async searchTerms(input: TermsInput): Promise<TermsResult> {
    if (input.question.includes("[terms-fails]")) throw new ShownError("Couldn't find textbook terms just now. Searched your words only.");
    const terms = FAKE_TERMS.find(([re]) => re.test(input.question))?.[1] ?? [];
    return { terms, model: null, inputTokens: 0, outputTokens: 0 };
  }

  async linkTopics(input: LinkInput): Promise<LinkResult> {
    if (input.topics.some((t) => t.title.includes("[link-fails]"))) throw new ShownError("Couldn't link topics to pages just now. Try again.");
    const links = input.topics.map((t) => {
      const words = t.title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 5);
      const pages = input.pages.filter((p) => words.some((w) => p.digest.toLowerCase().includes(w))).map((p) => p.n).slice(0, 5);
      return { topic: t.n, pages };
    });
    return { links, model: null, inputTokens: 0, outputTokens: 0 };
  }

  async keyPoints(input: KeyPointsInput): Promise<KeyPointsResult> {
    const first = input.turns.find((t) => t.role === "user")?.content ?? "";
    // Test hooks: "[points-fail]" in the first question fails; "[topic:X]" suggests topic X;
    // "[exact-miss]" adds an exact value that is not in the chat, so the app's check leaves it out.
    if (first.includes("[points-fail]")) throw new ShownError("Couldn't make key points just now. Try again.");
    const topic = /\[topic:([^\]]+)\]/.exec(first)?.[1] ?? input.topics[0] ?? "Fake topic";
    const deeper = input.deeper ?? [];
    return {
      gist: `Fake gist about ${input.quote.trim()}.`,
      points: [
        `This branch had ${input.turns.length} messages.`, `It started from: ${input.quote}`, "Fake point three.",
        ...deeper.map((d) => `From deeper: ${d.title}`),
      ],
      exact: [input.quote.trim(), ...(input.turns.some((t) => t.role === "user" && t.content.includes("[exact-miss]")) ? ["Made-up value 42"] : [])],
      open: ["Fake open question?"],
      topic,
      model: null, inputTokens: null, outputTokens: null,
    };
  }

  /**
   * Long chats: a running note made by code. Test hooks in the folded questions: "[fold-fail]" fails;
   * "[fold-miss]" adds an exact value that isn't in the chat; "[exact:X]" adds X as an exact value.
   */
  async foldNote(input: FoldInput): Promise<FoldResult> {
    const asked = input.turns.filter((t) => t.role === "user").map((t) => t.content);
    if (asked.some((q) => q.includes("[fold-fail]"))) throw new ShownError("Fake fold failure.");
    const exact = [
      ...(input.previous?.exact ?? []),
      ...asked.flatMap((q) => [...q.matchAll(/\[exact:([^\]]+)\]/g)].map((m) => m[1]!)),
      ...(asked.some((q) => q.includes("[fold-miss]")) ? ["Invented 99"] : []),
    ];
    return {
      gist: `Fake running note covering questions 1 to ${input.to}.`,
      points: [...(input.previous?.points ?? []), ...asked.map((q, i) => `Q${input.from + i}: ${q.replace(/\s+/g, " ").slice(0, 60)}`)].slice(-20),
      exact,
      open: input.previous?.open ?? [],
      model: null, inputTokens: null, outputTokens: null,
    };
  }

  async bringBackDraft(input: { quote: string; turns: ChatTurn[]; deeper?: DeeperNote[] }): Promise<string> {
    // Test hook: "[draft-fail]" in the first question fails.
    if (input.turns.find((t) => t.role === "user")?.content.includes("[draft-fail]")) throw new ShownError("Couldn't draft it just now. Write it yourself, or try again.");
    const deeper = input.deeper?.length ? ` Deeper: ${input.deeper.map((d) => d.title).join(", ")}.` : "";
    return `Fake draft: what ${input.turns.length} messages taught about ${input.quote.trim()}.${deeper}`;
  }

  async quiz(input: QuizInput): Promise<string[]> {
    // Test hook: "[quiz-fail]" in the first question fails.
    if (input.turns.find((t) => t.role === "user")?.content.includes("[quiz-fail]")) throw new ShownError("Couldn't make a test just now. Try again.");
    return [`What did you highlight?`, `How many key points are there?`, `Say one thing you learned.`];
  }

  async checkQuiz(input: QuizInput, items: QuizCheckItem[]): Promise<QuizVerdict[]> {
    // Fake marking: a reply containing the highlighted words is right, an empty one is wrong, anything else is partly right.
    return items.map(({ reply }) => {
      const r = reply.trim().toLowerCase();
      if (!r) return { verdict: "wrong" as const, note: "No answer. Re-read the key points." };
      if (input.quote && r.includes(input.quote.toLowerCase())) return { verdict: "right" as const, note: "Right." };
      return { verdict: "partly" as const, note: `Partly. Look again at: ${input.points[0] ?? input.quote}` };
    });
  }
}

const FENCE = "```";

/** Test hooks for the UX review items: markdown a real answer can contain. */
function fakeExtras(question: string): string {
  const parts: string[] = [];
  if (question.includes("[sections]")) {
    // UI pass 2 item 3: a long answer with headings.
    parts.push(
      "## What it is", "Chunking splits a document into parts.",
      "## Why it matters", "Small parts are easier to find.",
      "## How to pick a size", "Start with a few hundred words.",
    );
  }
  if (question.includes("[table]")) {
    parts.push(["| Text | Embedding |", "|---|---:|", "| refund policy | 0.9, 0.1 |", "| pizza recipe | 0.1, 0.9 |"].join("\n"));
  }
  if (question.includes("[long-code]")) {
    const long = `result = retriever.search(query=question, top_k=5, filters={"source": "handbook", "year": 2026}, rerank=True, min_score=0.42)`;
    parts.push([`${FENCE}python`, long, FENCE].join("\n"), "After the long code.");
  }
  if (question.includes("[code]")) {
    parts.push([`${FENCE}python`, 'print("hello")', FENCE].join("\n"), "After the code.");
  }
  if (question.includes("[diagram]") || question.includes("Draw a small diagram")) {
    parts.push(
      "This shows the flow.",
      [`${FENCE}mermaid`, "flowchart LR", '  Q["Your question"] --> R["Find chunks"]', '  R --> A["Answer"]', FENCE].join("\n"),
      "After the diagram.",
    );
  }
  // Picture blocks (12 Dec): one of each shape, and one that can't be read.
  const PICTURES: Record<string, string[]> = {
    "[pic-steps]": ["layout: steps", "title: How a container test runs", "build | Build image | Docker makes the image from your Dockerfile", "container | Start container | The app runs in a fresh, clean box", "test | Run tests | Your tests call the app inside it", "trash | Remove container | Nothing is left behind for the next run"],
    "[pic-cycle]": ["layout: cycle", "title: The test-fix loop", "code | Write a test | Say what should happen", "play | Run it | Watch it fail first", "tool | Fix the code | Make the test pass", "refresh | Run again | Keep it green"],
    "[pic-layers]": ["layout: layers", "title: The testing pyramid", "browser | UI tests | Few, slow, closest to the user", "api | API tests | Some, quick, check the parts talk", "test | Unit tests | Many, fast and cheap"],
    "[pic-hub]": ["layout: hub", "title: What a CI pipeline needs", "pipeline | CI pipeline | Runs on every push", "git | Source code | The branch that changed", "container | Build | A fresh image each time", "test | Tests | Fast ones first", "shield | Security scan | Known holes in packages"],
    "[pic-compare]": ["layout: compare", "title: Manual vs automated testing", "side: Manual testing", "eye | Human eyes | Spots odd things nobody planned for", "clock | Slow to repeat | Every run takes a person's time", "side: Automated testing", "robot | Same every time | Runs the same steps exactly", "speed | Fast to repeat | Hundreds of checks in minutes"],
    "[bad-picture]": ["layout: spiral", "title: Not a shape the app knows", "a | b | c"],
  };
  for (const [hook, lines] of Object.entries(PICTURES)) {
    if (question.includes(hook)) parts.push([`${FENCE}picture`, ...lines, FENCE].join("\n"));
  }
  if (question.includes("[colour-diagram]")) {
    // 12 Dec: boxes marked by meaning, two with icons.
    parts.push([`${FENCE}mermaid`, "flowchart TD", "  A@{ icon: \"st:code\", form: \"rounded\", label: \"Code commit\", pos: \"b\" }", "  B[\"Build image\"]:::step", "  C{\"Tests pass?\"}:::check", "  D[\"Fix the bug\"]:::problem", "  E@{ icon: \"st:deploy\", form: \"rounded\", label: \"Deploy\", pos: \"b\" }", "  A --> B --> C", "  C -->|No| D --> B", "  C -->|Yes| E", "  class A start", "  class E result", FENCE].join("\n"));
  }
  if (question.includes("[chart]")) {
    // 12 Dec: a chart comparing numbers.
    parts.push([`${FENCE}vega-lite`, JSON.stringify({ mark: "bar", data: { values: [{ tool: "Unit", seconds: 2 }, { tool: "API", seconds: 9 }, { tool: "UI", seconds: 40 }] }, encoding: { x: { field: "tool", type: "nominal", title: "Test kind" }, y: { field: "seconds", type: "quantitative", title: "Seconds" } } }, null, 2), FENCE].join("\n"));
  }
  if (question.includes("[wiggers]")) {
    // 16 Dec: the app's own Wiggers diagram, with the ejection phase highlighted.
    parts.push(["The diagram shows one heartbeat; the shaded part is ejection.", `${FENCE}wiggers`, "highlight: ejection", FENCE].join("\n"));
  }
  if (question.includes("[url-chart]")) {
    // 12 Dec: a chart that asks to load data from a web address; the app must not draw or fetch it.
    parts.push([`${FENCE}vega-lite`, JSON.stringify({ mark: "bar", data: { url: "http://127.0.0.1:4399/should-not-load.json" }, encoding: { x: { field: "a", type: "nominal" }, y: { field: "b", type: "quantitative" } } }), FENCE].join("\n"));
  }
  if (question.includes("[vs-table]")) {
    // 12 Dec: an "X vs Y" table (empty top-left name) and a normal one.
    parts.push(["|  | RAG | Fine-tuning |", "| --- | --- | --- |", "| Best for | Facts, changing data | Style, fixed formats |", "| Updating | Edit the documents | Train again |"].join("\n"));
    parts.push(["| Step | What it does |", "| --- | --- |", "| Chunk | Splits documents |", "| Embed | Turns pieces into numbers |"].join("\n"));
  }
  if (question.includes("[math]")) {
    // 12 Dec: a formula next to a price.
    parts.push("The chance of a six is $$p = \\frac{1}{6}$$ and the run costs $0.10 or $0.20.");
  }
  if (question.includes("[seq-diagram]")) {
    // 12 Dec: quotes in a sequence diagram, as Claude wrote them; the app takes them out.
    parts.push([`${FENCE}mermaid`, "sequenceDiagram", 'participant T as "Test"', 'participant D as "Docker"', 'T->>D: "Start postgres"', 'D-->>T: "Ready"', FENCE].join("\n"));
  }
  if (question.includes("[five-diagram]")) {
    // 12 Dec: five boxes left to right, a little wider than the column.
    parts.push([`${FENCE}mermaid`, "flowchart LR", 'A["On-prem containers"] --> B["Push images to ECR"]', 'B --> C["Deploy on ECS or EKS"]', 'C --> D["Test in AWS"]', 'D --> E["Switch endpoints to AWS"]', FENCE].join("\n"));
  }
  if (question.includes("[wide-diagram]")) {
    // 12 Dec: seven boxes left to right, too wide to read on a laptop.
    parts.push([`${FENCE}mermaid`, "flowchart LR", ...["Code commit", "Build image", "Lint and scan image", "Start container", "Run functional tests", "Integration tests", "Push image"].map((t, i, all) => i < all.length - 1 ? `  N${i}["${t}"] --> N${i + 1}["${all[i + 1]}"]` : "").filter(Boolean), FENCE].join("\n"));
  }
  if (question.includes("[bad-diagram]")) {
    parts.push([`${FENCE}mermaid`, "flowchart LR", "  A[[[ -->", FENCE].join("\n"));
  }
  if (question.includes("[blocks]")) {
    // Teaching blocks (12 Dec): one of each kind the app draws.
    parts.push(
      [`${FENCE}keyidea`, "Retrieval picks the right text first.", FENCE].join("\n"),
      [`${FENCE}steps`, "1. **Split** the documents into chunks.", "2. **Compare** each chunk with the question.", "3. **Answer** from the best chunks.", FENCE].join("\n"),
      [`${FENCE}example`, "A refund question finds the refund policy chunk.", FENCE].join("\n"),
      [`${FENCE}watchout`, "Chunks that are too big hide the answer.", FENCE].join("\n"),
      "After the blocks.",
    );
  }
  if (question.includes("[check]") || question.includes("Give me one check question")) {
    parts.push([`${FENCE}check`, "Which step finds the best chunks?", "A) Split", "B) Compare", "C) Answer", "Answer: B", "Why: Comparing scores each chunk against the question.", FENCE].join("\n"));
  }
  if (question.includes("[slow-tail]")) {
    // 15 Dec: words after a block keep the answer arriving for about a second, so tests can act in that moment.
    parts.push(`Still writing.${" more".repeat(40)}`);
  }
  if (question.includes("[bad-check]")) {
    parts.push([`${FENCE}check`, "Which step finds the best chunks?", "A) Split", "B) Compare", FENCE].join("\n"));
  }
  if (question.includes("[offer]")) {
    // 11 Dec, idea A: an answer that ends with an offer.
    parts.push("Want me to show how embeddings replace the word-counting trick?");
  }
  return parts.length ? `\n\n${parts.join("\n\n")}` : "";
}

/** Web search (13 Dec): when the Claude account doesn't allow web search. */
export const SEARCH_OFF_MESSAGE =
  "Web search is turned off for your Claude account. Turn it on in the Claude Console, or switch search off for this chat.";

export async function createProvider(env: NodeJS.ProcessEnv): Promise<ChatProvider> {
  const name = env.PROVIDER ?? "fake";
  if (name === "fake") return new FakeProvider(Number(env.FAKE_DELAY_MS ?? 0));
  if (name === "claude") {
    const { ClaudeProvider } = await import("./claude.ts");
    return new ClaudeProvider({
      model: env.CLAUDE_MODEL ?? "claude-sonnet-5-5",
      effort: parseEffort(env.CLAUDE_EFFORT),
      // Phase 1a (16 Dec): the cheaper model for simple jobs such as linking topics to pages.
      fastModel: env.CLAUDE_FAST_MODEL ?? "claude-haiku-5-5",
    });
  }
  throw new Error(`Unknown PROVIDER "${name}". Use "fake" or "claude".`);
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

function parseEffort(value: string | undefined): Effort {
  const allowed: Effort[] = ["low", "medium", "high", "xhigh", "max"];
  if (value === undefined || value === "") return "low";
  if ((allowed as string[]).includes(value)) return value as Effort;
  throw new Error(`CLAUDE_EFFORT must be one of ${allowed.join(", ")}`);
}

/** Phase 1a slice 5: fake exam practice with the shape each exam type asks for, citing the first page. */
function fakeExam(exam: { kind: "university" | "competitive"; numericals: boolean }, page: string): string {
  const parts = exam.kind === "university"
    ? ["", "", "## 10-mark answer", "", `1. Fake point [${page}].`, "", "## 5-mark answer", "", `1. Fake short point [${page}].`]
    : ["", "", "```check", "Fake question one?", "A) One", "B) Two", "C) Three", "D) Four", "Answer: B", `Why: Fake reason [${page}].`, "```",
        "", "```check", "Fake question two?", "A) One", "B) Two", "C) Three", "D) Four", "Answer: C", `Why: Fake reason [${page}].`, "```"];
  if (exam.numericals) parts.push("", "## Worked problems", "", `Step 1: fake given values [${page}].`);
  return `${parts.join("\n")}\n\n`;
}
