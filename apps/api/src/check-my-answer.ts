import { Annotation, END, Send, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { numberOnPage, numbersIn } from "./answer-check.ts";
import type { ExamShape } from "./book.ts";
import { traced } from "./tracing.ts";

/**
 * R2 (19 Dec 2026): Check my answer. A student's exam answer is split into claims, each claim is found in the
 * student's own books, checked (supported / not in your book / contradicts), and the answer's shape gets short
 * feedback for the subject's exam. A LangGraph graph: proposal 2026-12-19-study-tree-r2-check-my-answer.md.
 *
 *   split ──► find (one task per claim, in parallel) ──► check ─┐
 *     │                                                         ├──► combine
 *     ├──► give shape ────────────────────────────────────────────┘
 *     └──► (no claims) combine
 *
 * The model calls are the provider's (Claude, or the fake in tests); the graph only decides the order.
 */

/**
 * v2 (19 Dec): eval 1 found the split "repairing" a swapped cause while restating it ("leads to" became "is
 * triggered by"), so the check passed it. The split now keeps the student's meaning, mistakes included, and the
 * check sees the student's own words next to each claim.
 */
export const MY_ANSWER_VERSION = "v4";
/**
 * v3 (19 Dec): speed. Traces showed one check call for all claims took 8–12 s of a 14–18 s check, as Haiku wrote a
 * reason for every claim in turn. Claims are now checked in small groups, all at once.
 * v4 (19 Dec): v3 passed a reversed cause whose own reason quoted the book the right way round, so the check prompt
 * now says to check the direction.
 */
export const CLAIMS_PER_CALL = 3;
/** Limits from the proposal: claims checked, words read, time. */
export const MAX_CLAIMS = 25;
export const MAX_ANSWER_WORDS = 800;
export const CHECK_TIMEOUT_MS = 30_000;
/** Pages a claim is checked against, and pages one check call reads (so a call stays near 20,000 tokens). */
export const PAGES_PER_CLAIM = 3;
export const PAGES_PER_CALL = 12;
/** Page text sent per page: the same whole-page cut as lessons (book.ts PAGE_CHARS). */
export const CLAIM_PAGE_CHARS = 6000;

// ---------- What the models return ----------

/** A claim keeps the student's own words (quote), so the screen can underline them in the answer. */
export const SplitSchema = z.object({
  claims: z.array(z.object({ quote: z.string(), claim: z.string() })),
});
export const SPLIT_SYSTEM = [
  "You split a student's exam answer into claims that can be checked against a textbook.",
  "A claim is one statement of fact: a definition, a number, a cause, a step, a name, a comparison.",
  "For each claim give quote: the student's exact words, copied character for character from the answer (a whole sentence or part of one),",
  "and claim: the statement in plain words, complete on its own (replace \"it\" or \"this\" with what it refers to).",
  "Never correct the student: keep exactly what the student says, including any mistake, the direction of cause and effect, increases and decreases, numbers and names, even when you know it is wrong.",
  "Leave out headings, opinions, and sentences that state no fact. Keep the answer's order. At most 25 claims.",
].join(" ");

export const ClaimCheckSchema = z.object({
  checks: z.array(
    z.object({
      n: z.number().int(),
      reason: z.string(),
      verdict: z.enum(["supported", "not in book", "contradicts"]),
      page: z.string(),
      book_words: z.string(),
    }),
  ),
});
export const CLAIM_CHECK_SYSTEM = [
  "You check a student's claims against pages of the student's own textbook.",
  "You get the pages, each starting with its label in square brackets, then numbered claims, each with the student's own words and the labels of the pages to check it against.",
  "Judge what the student wrote: if the claim and the student's words differ, the student's words count.",
  "For each claim, first give a short reason: what those pages say about it. Then the verdict:",
  "\"supported\" if the pages state it or it follows directly from them;",
  "\"contradicts\" if the pages say something different: another number, the opposite effect, a different name or cause;",
  "\"not in book\" if the pages say nothing either way.",
  "Check the direction: if the pages say A causes or leads to B and the student says B causes or leads to A, or says an increase where the pages say a decrease, that contradicts, even though the same words appear.",
  "page: the label of the page you relied on, exactly as written, or an empty string for \"not in book\".",
  "book_words: the page's own words, copied exactly, that support or contradict the claim (one sentence at most), or an empty string.",
  "Judge only against the pages, not your own knowledge: a true fact the pages don't contain is \"not in book\". The verdict must agree with the reason.",
].join(" ");

export const ShapeSchema = z.object({ points: z.array(z.string()) });
export function shapeSystem(exam: ExamShape): string {
  const named = exam.name ? ` (${exam.name})` : "";
  const shape = exam.kind === "university"
    ? `a university written exam${named}: a one-line definition or introduction, the main points in order (headings or numbered), an example or a labelled diagram where it helps, and a short conclusion`
    : `a competitive exam${named}: short, exact statements, the key terms and numbers, and no padding`;
  return [
    `You give a student short feedback on the shape of an exam answer, for ${shape}.`,
    "Do not judge whether the facts are right: another check does that.",
    "Give two to four points, each one short sentence: what the answer does well, and what is missing or out of order.",
    "Talk to the student (\"you\"). Plain words. No marks or scores.",
  ].join(" ");
}

// ---------- What the graph gives back ----------

export type ClaimVerdict = "supported" | "not in book" | "contradicts";
export interface FoundPage {
  label: string;
  materialId: string;
  pdfPage: number;
  text: string;
}
export interface CheckedClaim {
  n: number;
  quote: string;
  claim: string;
  verdict: ClaimVerdict;
  reason: string;
  /** The page relied on, and its words, when there is one. */
  page: { label: string; materialId: string; pdfPage: number } | null;
  bookWords: string;
  /** Set when a free rule changed the model's verdict. */
  rule?: string;
}
export interface MyAnswerCheck {
  version: string;
  status: "done" | "not covered" | "no claims";
  claims: CheckedClaim[];
  shape: string[];
  /** Pages behind the red and grey claims, in claim order. */
  readAgain: { label: string; materialId: string; pdfPage: number }[];
  /** Claims past the limit, not checked. */
  unchecked: number;
  usage: { model: string | null; inputTokens: number; outputTokens: number };
  ms: number;
}

export interface Usage {
  model: string | null;
  inputTokens: number;
  outputTokens: number;
}
/** The three model calls, as the provider makes them. */
export interface MyAnswerModel {
  splitClaims(input: { question: string; answer: string }): Promise<z.infer<typeof SplitSchema> & Usage>;
  checkClaims(input: { content: string }): Promise<z.infer<typeof ClaimCheckSchema> & Usage>;
  answerShape(input: { question: string; answer: string; exam: ExamShape }): Promise<z.infer<typeof ShapeSchema> & Usage>;
}
export interface MyAnswerInput {
  question: string;
  answer: string;
  exam: ExamShape;
}
export interface MyAnswerDeps {
  model: MyAnswerModel;
  /** The best pages of the subject's books for one claim (the topic's pages first, then search), best first. */
  findPages(claim: string): Promise<FoundPage[]>;
  /** Steps done so far, for the screen ("Finding your points in the book… 6 of 9"). */
  onStep?: (step: string) => void;
}

// ---------- Small pieces, tested on their own ----------

/** The answer, cut to MAX_ANSWER_WORDS. */
export function limitWords(answer: string): string {
  const words = answer.trim().split(/\s+/);
  return words.length <= MAX_ANSWER_WORDS ? answer.trim() : `${words.slice(0, MAX_ANSWER_WORDS).join(" ")} …`;
}

/** The model's quote, if the answer really has it (case and spaces aside); otherwise the claim is shown without one. */
export function realQuote(answer: string, quote: string): string {
  const q = quote.trim();
  if (!q) return "";
  const flat = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
  return flat(answer).includes(flat(q)) ? q : "";
}

/**
 * Groups claims so one check call reads at most PAGES_PER_CALL pages. Claims sharing pages go together.
 * Each group: its claims (by n) and the pages they need.
 */
export function groupForCheck(claims: { n: number; pages: FoundPage[] }[], perCall = CLAIMS_PER_CALL): { claims: number[]; pages: FoundPage[] }[] {
  const groups: { claims: number[]; pages: FoundPage[] }[] = [];
  for (const c of claims) {
    if (!c.pages.length) continue;
    const key = (p: FoundPage) => `${p.materialId}:${p.pdfPage}`;
    const fits = groups.find((g) => g.claims.length < perCall && new Set([...g.pages, ...c.pages].map(key)).size <= PAGES_PER_CALL);
    const group = fits ?? (groups.push({ claims: [], pages: [] }), groups[groups.length - 1]!);
    group.claims.push(c.n);
    for (const p of c.pages) if (!group.pages.some((g) => key(g) === key(p))) group.pages.push(p);
  }
  return groups;
}

export function checkContent(group: { claims: number[]; pages: FoundPage[] }, claims: Map<number, { claim: string; quote?: string; pages: FoundPage[] }>): string {
  const pages = group.pages.map((p) => `[${p.label}]\n${p.text.slice(0, CLAIM_PAGE_CHARS)}`).join("\n\n---\n\n");
  const list = group.claims
    .map((n) => {
      const c = claims.get(n)!;
      const own = c.quote ? `\n   Student's words: ${c.quote}` : "";
      return `${n}. ${c.claim}${own}\n   Check against: ${c.pages.map((p) => `[${p.label}]`).join(", ")}`;
    })
    .join("\n");
  return `Pages:\n\n${pages}\n\nClaims to check:\n${list}`;
}

/**
 * The free number rule: a "supported" claim with a number that is on none of its pages can't be supported by them.
 * It becomes "not in book" (the model may have matched the idea and missed the number).
 */
export function numberRule(claim: string, verdict: ClaimVerdict, pages: FoundPage[]): { verdict: ClaimVerdict; rule?: string } {
  if (verdict !== "supported") return { verdict };
  const missing = numbersIn(claim).filter((n) => !pages.some((p) => numberOnPage(n, p.text)));
  return missing.length ? { verdict: "not in book", rule: `the number ${missing[0]} is not on the pages` } : { verdict };
}

const addUsage = (a: Usage, b: Usage): Usage => ({
  model: b.model ?? a.model,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
});
const NO_USAGE: Usage = { model: null, inputTokens: 0, outputTokens: 0 };

// ---------- The graph ----------

interface SplitClaim {
  n: number;
  quote: string;
  claim: string;
}
interface ClaimPages {
  n: number;
  pages: FoundPage[];
}

const State = Annotation.Root({
  question: Annotation<string>(),
  answer: Annotation<string>(),
  exam: Annotation<ExamShape>(),
  claims: Annotation<SplitClaim[]>({ reducer: (_a, b) => b, default: () => [] }),
  unchecked: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  /** Filled by the per-claim find tasks, which run in parallel: each adds its own. */
  found: Annotation<ClaimPages[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  checked: Annotation<CheckedClaim[]>({ reducer: (_a, b) => b, default: () => [] }),
  shape: Annotation<string[]>({ reducer: (_a, b) => b, default: () => [] }),
  usage: Annotation<Usage>({ reducer: addUsage, default: () => NO_USAGE }),
  /** Only in a find task's input: the claim it finds pages for. */
  one: Annotation<SplitClaim | null>({ reducer: (_a, b) => b, default: () => null }),
});
type S = typeof State.State;

export function buildMyAnswerGraph(deps: MyAnswerDeps) {
  const split = async (s: S): Promise<Partial<S>> => {
    const r = await deps.model.splitClaims({ question: s.question, answer: s.answer });
    const all = r.claims.filter((c) => c.claim.trim());
    const claims = all.slice(0, MAX_CLAIMS).map((c, i) => ({ n: i + 1, quote: realQuote(s.answer, c.quote), claim: c.claim.trim() }));
    deps.onStep?.(`Found ${claims.length} points in your answer`);
    return { claims, unchecked: all.length - claims.length, usage: r };
  };

  let done = 0;
  const find = async (s: S): Promise<Partial<S>> => {
    const c = s.one!;
    const pages = (await deps.findPages(c.claim)).slice(0, PAGES_PER_CLAIM);
    deps.onStep?.(`Finding your points in the book… ${++done} of ${s.claims.length}`);
    return { found: [{ n: c.n, pages }] };
  };

  const check = async (s: S): Promise<Partial<S>> => {
    const byN = new Map(s.claims.map((c) => [c.n, { ...c, pages: s.found.find((f) => f.n === c.n)?.pages ?? [] }]));
    const groups = groupForCheck([...byN.values()]);
    // All groups at once; the screen counts the points as their group finishes.
    const total = groups.reduce((n, g) => n + g.claims.length, 0);
    let checkedSoFar = 0;
    deps.onStep?.(`Checking your points against the pages… 0 of ${total}`);
    const results = await Promise.all(groups.map(async (g) => {
      const r = await deps.model.checkClaims({ content: checkContent(g, byN) });
      checkedSoFar += g.claims.length;
      deps.onStep?.(`Checking your points against the pages… ${checkedSoFar} of ${total}`);
      return r;
    }));
    let usage = NO_USAGE;
    const verdicts = new Map<number, z.infer<typeof ClaimCheckSchema>["checks"][number]>();
    for (const r of results) {
      usage = addUsage(usage, r);
      for (const c of r.checks) if (byN.has(c.n)) verdicts.set(c.n, c);
    }
    const checked: CheckedClaim[] = [...byN.values()].map((c) => {
      const v = verdicts.get(c.n);
      if (!c.pages.length || !v) {
        return { n: c.n, quote: c.quote, claim: c.claim, verdict: "not in book", reason: c.pages.length ? "Not checked." : "No page of your books is about this.", page: null, bookWords: "" };
      }
      const page = c.pages.find((p) => p.label === v.page.trim().replace(/^\[|\]$/g, "")) ?? null;
      const ruled = numberRule(c.claim, v.verdict, c.pages);
      return {
        n: c.n, quote: c.quote, claim: c.claim, verdict: ruled.verdict, reason: v.reason,
        page: page && ruled.verdict !== "not in book" ? { label: page.label, materialId: page.materialId, pdfPage: page.pdfPage } : null,
        bookWords: ruled.verdict === "not in book" ? "" : v.book_words.trim(),
        ...(ruled.rule ? { rule: ruled.rule } : {}),
      };
    });
    return { checked, usage };
  };

  const shape = async (s: S): Promise<Partial<S>> => {
    const r = await deps.model.answerShape({ question: s.question, answer: s.answer, exam: s.exam });
    return { shape: r.points.map((p) => p.trim()).filter(Boolean).slice(0, 4), usage: r };
  };

  return new StateGraph(State)
    .addNode("split", split)
    .addNode("find", find)
    .addNode("check", check)
    .addNode("give shape", shape)
    .addNode("combine", () => ({}))
    .addEdge(START, "split")
    // After split: one find task per claim, and the shape feedback, all at once. No claims: straight to combine.
    .addConditionalEdges(
      "split",
      (s: S) => (s.claims.length ? [...s.claims.map((one) => new Send("find", { ...s, one })), "give shape"] : "combine"),
      ["find", "give shape", "combine"],
    )
    .addEdge("find", "check")
    .addEdge(["check", "give shape"], "combine")
    .addEdge("combine", END)
    .compile();
}

async function checkMyAnswerNow(deps: MyAnswerDeps, input: MyAnswerInput): Promise<MyAnswerCheck> {
  const started = Date.now();
  const graph = buildMyAnswerGraph(deps);
  const s = (await graph.invoke(
    { question: input.question.trim(), answer: limitWords(input.answer), exam: input.exam },
    { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) },
  )) as S;
  const claims = [...s.checked].sort((a, b) => a.n - b.n);
  const covered = claims.some((c) => c.page !== null || c.verdict !== "not in book");
  const status: MyAnswerCheck["status"] = s.claims.length === 0 ? "no claims" : covered ? "done" : "not covered";
  const seen = new Set<string>();
  const readAgain: MyAnswerCheck["readAgain"] = [];
  for (const c of claims) {
    if (c.verdict === "supported") continue;
    const pages = c.page ? [c.page] : (s.found.find((f) => f.n === c.n)?.pages ?? []).slice(0, 1);
    for (const p of pages) {
      const key = `${p.materialId}:${p.pdfPage}`;
      if (seen.has(key)) continue;
      seen.add(key);
      readAgain.push({ label: p.label, materialId: p.materialId, pdfPage: p.pdfPage });
    }
  }
  return { version: MY_ANSWER_VERSION, status, claims, shape: s.shape, readAgain: readAgain.slice(0, 6), unchecked: s.unchecked, usage: s.usage, ms: Date.now() - started };
}

/** R2: check a student's answer. Traced in LangSmith as one "check my answer" run with the graph's steps inside. */
export const checkMyAnswer = traced("check my answer", checkMyAnswerNow, {
  runType: "chain",
  inputs: (_deps: MyAnswerDeps, input: MyAnswerInput) => ({ question: input.question, answer: input.answer.slice(0, 2000), exam: input.exam.kind }),
  outputs: (r: MyAnswerCheck) => ({
    status: r.status,
    claims: r.claims.length,
    supported: r.claims.filter((c) => c.verdict === "supported").length,
    notInBook: r.claims.filter((c) => c.verdict === "not in book").length,
    contradicts: r.claims.filter((c) => c.verdict === "contradicts").length,
    ms: r.ms,
  }),
});
