import Anthropic from "@anthropic-ai/sdk";
import { traced } from "./tracing.ts";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { AnswerCheck } from "@study-tree/contracts";
import { PAGE_CHARS } from "./book.ts";
import { ShownError, type ChatProvider } from "./provider.ts";

/**
 * Answer check (RAG learning, Step 5). Two layers:
 *   Layer 1, free rules: every cited page was sent; every number in a cited sentence is on a cited page; a question
 *   the books don't cover gets "Not in your material".
 *   Layer 2, a Haiku check: for each cited sentence, do its pages support it? yes, partly or no.
 * The app runs it on lessons, exam practice and Explain better (proposal 2026-12-19, Part A); the test set's runner
 * (retrieval/answers.ts) runs it on the test questions and on planted mistakes.
 */

export interface SentPage {
  label: string;
  text: string;
}

export interface Sentence {
  n: number;
  text: string;
  /** Labels cited in this sentence, as written. */
  labels: string[];
}

export interface Issue {
  rule: "page not sent" | "number not on page" | "should say not in material";
  sentence: number | null;
  detail: string;
}

const CITE = /\[([^\[\]]+?(?:PDF )?p\. \d+)\]/g;
export const NOT_IN_MATERIAL = /not in your material/i;

/** Splits an answer into sentences, keeping each sentence's citations with it. */
export function sentences(answer: string): Sentence[] {
  const out: Sentence[] = [];
  for (const line of answer.split("\n")) {
    if (!line.trim() || /^\s*(```|\|?\s*-{3})/.test(line)) continue;
    // A new sentence starts after . ! ? or a citation, at a capital, a digit, a quote or a bracket that opens text.
    for (const part of line.split(/(?<=[.!?]|\])(?<!\bp\.|\be\.g\.|\bi\.e\.)\s+(?=[A-Z0-9*“"(])/)) {
      const text = part.trim();
      if (text.length < 3) continue;
      const labels = [...text.matchAll(CITE)].map((m) => m[1]!);
      out.push({ n: out.length + 1, text, labels });
    }
  }
  // A citation on its own (after a line break) belongs to the sentence before it.
  for (let i = out.length - 1; i > 0; i--) {
    if (out[i]!.text.replace(CITE, "").trim() === "") {
      out[i - 1]!.labels.push(...out[i]!.labels);
      out.splice(i, 1);
    }
  }
  out.forEach((s, i) => (s.n = i + 1));
  return out;
}

/** Numbers worth checking: two or more digits, or a decimal. Single digits are often written as words in books. */
export function numbersIn(text: string): string[] {
  const plain = text
    .replace(CITE, " ")
    .replace(/^\s*(?:[-*]|\d+[.)])\s+/, " ") // list markers
    .replace(/\*\*/g, "");
  return [...plain.matchAll(/(?<![\w.])\d+(?:[.,]\d+)?(?![\w])/g)].map((m) => m[0].replace(",", "")).filter((n) => n.length >= 2 || n.includes("."));
}

const UNITS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** 10 to 99 as a book writes it in words ("ninety-nine"), or null. Books spell out numbers that start a sentence. */
function inWords(n: number): string | null {
  if (!Number.isInteger(n) || n < 10 || n > 99) return null;
  if (n < 20) return UNITS[n]!;
  return TENS[Math.floor(n / 10)]! + (n % 10 ? `[- ]${UNITS[n % 10]}` : "");
}

export function numberOnPage(n: string, page: string): boolean {
  const flat = page.replace(/(\d),(\d{3})/g, "$1$2");
  if (new RegExp(`(?<![\\d.])${n.replace(".", "\\.")}(?![\\d])`).test(flat)) return true;
  const words = inWords(Number(n));
  return words !== null && new RegExp(`\\b${words}\\b`, "i").test(flat);
}

export interface Layer1Input {
  answer: string;
  sent: SentPage[];
  /** From search: true when the best page is a weak match (see Step 1's "not in the book" signal). */
  weakMatch: boolean;
}

export function layer1(input: Layer1Input): { sentences: Sentence[]; issues: Issue[] } {
  const ss = sentences(input.answer);
  const byLabel = new Map(input.sent.map((p) => [p.label, p.text]));
  const issues: Issue[] = [];
  for (const s of ss) {
    for (const l of s.labels) if (!byLabel.has(l)) issues.push({ rule: "page not sent", sentence: s.n, detail: l });
    const pages = s.labels.map((l) => byLabel.get(l)).filter((t): t is string => t !== undefined);
    if (!pages.length) continue;
    for (const n of numbersIn(s.text)) {
      if (!pages.some((p) => numberOnPage(n, p))) issues.push({ rule: "number not on page", sentence: s.n, detail: n });
    }
  }
  if (input.weakMatch && !NOT_IN_MATERIAL.test(input.answer)) {
    issues.push({ rule: "should say not in material", sentence: null, detail: "search found only weak matches" });
  }
  return { sentences: ss, issues };
}

// ---------- Layer 2: the Haiku check ----------

export type Verdict = "yes" | "partly" | "no";
/**
 * The reason comes before the verdict, so the model thinks before it commits. With the verdict first (v1), the real
 * check (19 Dec) gave a "no" whose own reason ended "so this is supported. Verdict corrected".
 */
export const CHECK_VERSION = "v2";
export const CheckSchema = z.object({
  checks: z.array(z.object({ n: z.number().int(), reason: z.string(), verdict: z.enum(["yes", "partly", "no"]) })),
});

export const CHECK_SYSTEM = [
  "You check a study answer against the textbook pages it cites.",
  "You get the pages, each starting with its label in square brackets, and numbered sentences from the answer, each with the labels it cites.",
  "For each sentence, first give a short reason: what its cited pages say about it, and anything missing or different. Then give the verdict:",
  "\"yes\" if the pages state it or it follows directly from them;",
  "\"partly\" if part is supported and part is not, or a detail such as a number or a name differs;",
  "\"no\" if the cited pages do not support it, even if it is true elsewhere.",
  "Judge only against the cited pages, not your own knowledge. The verdict must agree with the reason.",
].join(" ");

export interface Layer2Result {
  checks: { n: number; verdict: Verdict; reason: string }[];
  model: string;
  inputTokens: number;
  outputTokens: number;
  retried: boolean;
}

/** What the checker reads: the pages, then the numbered sentences that cite them. Null when nothing cites a page. */
export function checkContent(ss: Sentence[], sent: SentPage[]): string | null {
  const cited = ss.filter((s) => s.labels.length);
  if (!cited.length) return null;
  const pages = sent.map((p) => `[${p.label}]\n${p.text}`).join("\n\n---\n\n");
  const list = cited.map((s) => `${s.n}. ${s.text}`).join("\n");
  return `Pages:\n\n${pages}\n\nSentences to check:\n${list}`;
}

export interface Mark {
  /** The sentence as it stands in the answer, to find it again when showing the answer. */
  sentence: string;
  why: string;
  by: "rules" | "check";
}

/** Plain words for a rule's finding, as the student sees it. */
function ruleWhy(i: Issue): string {
  if (i.rule === "page not sent") return `It cites ${i.detail}, a page this answer wasn't given.`;
  if (i.rule === "number not on page") return `${i.detail} isn't on the page it cites.`;
  return "Your books may not cover this.";
}

/**
 * The sentences to mark (proposal 2026-12-19, Part A): a rule flags it, or the check says "no". "Partly" isn't
 * shown: on the test set it fired on a quarter of all sentences, nearly all wording quibbles.
 */
export function marksFor(ss: Sentence[], issues: Issue[], checks: { n: number; verdict: Verdict; reason: string }[]): Mark[] {
  const marks = new Map<number, Mark>();
  for (const i of issues) {
    if (i.sentence === null || marks.has(i.sentence)) continue;
    const s = ss.find((x) => x.n === i.sentence);
    if (s) marks.set(s.n, { sentence: s.text, why: ruleWhy(i), by: "rules" });
  }
  for (const c of checks) {
    if (c.verdict !== "no" || marks.has(c.n)) continue;
    const s = ss.find((x) => x.n === c.n);
    if (s) marks.set(s.n, { sentence: s.text, why: c.reason, by: "check" });
  }
  return [...marks.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => m);
}

/**
 * Haiku checks each cited sentence. Structured outputs keep the reply in the schema; if it still fails to parse,
 * one retry (ICMR's habit). Haiku 5.5 rejects a non-default temperature, so low effort keeps it steady instead.
 */
export async function layer2(client: Anthropic, ss: Sentence[], sent: SentPage[], model = "claude-haiku-5-5"): Promise<Layer2Result> {
  const content = checkContent(ss, sent);
  if (!content) return { checks: [], model, inputTokens: 0, outputTokens: 0, retried: false };
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await client.messages.parse({
        model,
        max_tokens: 4000,
        output_config: { effort: "low", format: zodOutputFormat(CheckSchema) },
        system: CHECK_SYSTEM,
        messages: [{ role: "user", content }],
      });
      if (!res.parsed_output) throw new Error(`no parsed output (stop_reason ${res.stop_reason})`);
      return {
        checks: res.parsed_output.checks,
        model: res.model,
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        retried: attempt > 0,
      };
    } catch (err) {
      if (err instanceof Anthropic.APIError && err.status !== undefined && err.status < 500 && err.status !== 429) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

// ---------- Planted mistakes: proving the checker can fail ----------

export type MutationKind = "wrong number" | "wrong page" | "outside fact";
export interface Mutation {
  kind: MutationKind;
  answer: string;
  /** The changed sentence's text after the change, to find it again in the mutated answer. */
  marker: string;
  detail: string;
}

const OUTSIDE = "This step is controlled mainly by vitamin C, which the liver releases on demand";

/** Plants one mistake of each kind in a good answer, where the answer allows it. Deterministic. */
export function mutate(answer: string, sent: SentPage[]): Mutation[] {
  const ss = sentences(answer).filter((s) => s.labels.length && s.labels.every((l) => sent.some((p) => p.label === l)));
  const out: Mutation[] = [];
  const byLabel = new Map(sent.map((p) => [p.label, p.text]));

  // A number the page really has, changed to one it doesn't.
  for (const s of ss) {
    const n = numbersIn(s.text).find((x) => !x.includes(".") && s.labels.some((l) => numberOnPage(x, byLabel.get(l)!)));
    if (!n) continue;
    let wrong = Math.round(Number(n) * 1.5) + 3;
    while (s.labels.some((l) => numberOnPage(String(wrong), byLabel.get(l)!))) wrong++;
    const changed = s.text.replace(new RegExp(`(?<![\\d.])${n}(?![\\d])`), String(wrong));
    out.push({ kind: "wrong number", answer: answer.replace(s.text, changed), marker: changed, detail: `${n} → ${wrong}` });
    break;
  }

  // A citation moved to another page that was sent (so the "page not sent" rule can't help).
  const others = sent.map((p) => p.label);
  for (const s of ss) {
    const from = s.labels[0]!;
    const to = others.find((l) => !s.labels.includes(l));
    if (!to) continue;
    const changed = s.text.replace(`[${from}]`, `[${to}]`);
    out.push({ kind: "wrong page", answer: answer.replace(s.text, changed), marker: changed, detail: `${from} → ${to}` });
    break;
  }

  // A sentence from outside the book, cited to a real page.
  const first = ss[0];
  if (first) {
    const added = `${OUTSIDE} [${first.labels[0]}].`;
    out.push({ kind: "outside fact", answer: answer.replace(first.text, `${first.text} ${added}`), marker: added, detail: "vitamin C sentence" });
  }
  return out;
}

// ---------- In the app ----------

/** Which answers are checked (proposal 2026-12-19, Q1): lessons, exam practice and Explain better, the Sonnet answers. */
export const CHECKED_HOWS: readonly string[] = ["topic", "exam", "better"];

/**
 * Checks a finished answer against the pages it was given: the free rules, then the provider's check on the cited
 * sentences. Never throws: a failed check comes back as "failed" with no marks, and the answer stays as it was.
 * Pages are cut to PAGE_CHARS, as Claude saw them.
 */
/** R1a: an "answer check" step in the trace, with the marks it gave. */
export const runAnswerCheck = traced("answer check", runAnswerCheckNow, {
  inputs: (_provider, answer, pages, weakMatch = false) => ({ answer, pages: pages.map((p) => p.label), weakMatch }),
  outputs: (r) => ({ status: r.status, marks: r.marks, ...(r.status === "done" ? { verdicts: r.verdicts } : {}) }),
});

async function runAnswerCheckNow(provider: Pick<ChatProvider, "checkAnswer">, answer: string, pages: { label: string; text: string }[], weakMatch = false): Promise<AnswerCheck> {
  try {
    const sent = pages.map((p) => ({ label: p.label, text: p.text.slice(0, PAGE_CHARS).trim() }));
    const l1 = layer1({ answer, sent, weakMatch });
    const content = checkContent(l1.sentences, sent);
    const r = content ? await provider.checkAnswer({ content }) : { checks: [], model: null, inputTokens: 0, outputTokens: 0 };
    return {
      status: "done",
      marks: marksFor(l1.sentences, l1.issues, r.checks),
      verdicts: r.checks,
      usage: { model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens },
    };
  } catch (err) {
    if (!(err instanceof ShownError)) console.error("answer check failed", err);
    return { status: "failed", marks: [] };
  }
}
