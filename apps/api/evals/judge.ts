import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { layer1, type SentPage } from "../src/answer-check.ts";
import { RETRIEVAL_DIR, readPage } from "../src/retrieval/common.ts";
import { NotCached, PRICES, logSpend } from "../src/retrieval/bench.ts";

/**
 * R1c (19 Dec 2026): the teaching suite's judge. Claude Haiku reads a lesson with the book pages it was given and
 * answers the same three questions as the marking sheet. It gives its reason before each answer (the 19 Dec lesson
 * from the answer check: a verdict written first, then explained, contradicted itself).
 * Its answers are trusted only once they agree with a person who knows the subject on at least 8 of 10 lessons.
 */

export const JUDGE_VERSION = "v1";
export const JUDGE_MODEL = "claude-haiku-5-5";

export const JudgeSchema = z.object({
  correct_reason: z.string(),
  correct: z.enum(["yes", "mostly", "no"]),
  clear_reason: z.string(),
  clear: z.enum(["yes", "mostly", "no"]),
  outside_reason: z.string(),
  outside: z.enum(["none", "a little", "a lot"]),
});
export type Judgement = z.infer<typeof JudgeSchema>;

export const JUDGE_SYSTEM = [
  "You review a lesson written for a student from pages of the student's own textbook. You get the pages, each with its label, then the lesson.",
  "Answer three questions. For each, first give a short reason, then the answer. The answer must agree with the reason.",
  "1. correct: does the lesson say what the pages say? yes = no errors; mostly = small slips or a claim that goes a little beyond the pages; no = a real error, or a claim the pages contradict.",
  "2. clear: would a first-year student follow it? yes = clear steps, terms explained; mostly = some jumps or unexplained terms; no = hard to follow.",
  "3. outside: the lesson must mark anything not from the pages with the words \"Not in your material\". How much unmarked content is NOT in the pages? none, a little (one or two small points), or a lot.",
  "Judge only against the pages, not your own knowledge of the subject. Citations in square brackets name the page a sentence comes from.",
].join("\n");

export interface Lesson {
  id: string;
  title: string;
  content: string;
  pages: { label: string; materialId: string; pdfPage: number }[];
  marks: number;
}

export const readLessons = (): Lesson[] => JSON.parse(readFileSync(`${RETRIEVAL_DIR}/evals/lessons-v1.json`, "utf8")) as Lesson[];

/** The founder's book is the test set's anatomy book (same PDF, checked 19 Dec), so pages are read from there, whole. */
export const lessonPages = (l: Lesson): SentPage[] => l.pages.map((p) => ({ label: p.label, text: readPage("anatomy", p.pdfPage).trim() }));

/** The free rules on a lesson: citations that name a page not sent, and numbers not on the cited page. */
export function lessonRules(l: Lesson): { cited: number; issues: { rule: string; detail: string }[] } {
  const r = layer1({ answer: l.content, sent: lessonPages(l), weakMatch: false });
  return { cited: r.sentences.filter((s) => s.labels.length).length, issues: r.issues.map((i) => ({ rule: i.rule, detail: i.detail })) };
}

const CACHE_FILE = `${RETRIEVAL_DIR}/evals/judge-${JUDGE_VERSION}.json`;
let cache: Record<string, Judgement & { inputTokens: number; outputTokens: number }> | null = null;
let client: Anthropic | null = null;
export let judgeUsd = 0;

export async function judge(l: Lesson, paid: boolean): Promise<Judgement> {
  cache ??= existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, "utf8")) : {};
  const pages = lessonPages(l);
  const key = createHash("sha1").update(JUDGE_VERSION).update(l.content).update(pages.map((p) => `${p.label}\u0000${p.text}`).join("\u0001")).digest("hex");
  if (cache![key]) return cache![key]!;
  if (!paid) throw new NotCached("A judge verdict");
  client ??= new Anthropic();
  const content = `${pages.map((p) => `[${p.label}]\n${p.text}`).join("\n\n---\n\n")}\n\n===== THE LESSON =====\n\n${l.content}`;
  const res = await client.messages.parse({
    model: JUDGE_MODEL,
    max_tokens: 3000,
    output_config: { format: zodOutputFormat(JudgeSchema) },
    system: JUDGE_SYSTEM,
    messages: [{ role: "user", content }],
  });
  if (!res.parsed_output) throw new Error(`The judge gave no answer (stop reason ${res.stop_reason}).`);
  const usd = res.usage.input_tokens * PRICES.haikuIn + res.usage.output_tokens * PRICES.haikuOut;
  judgeUsd += usd;
  logSpend("Haiku judge", usd);
  cache![key] = { ...res.parsed_output, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
  writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1));
  return res.parsed_output;
}

/** A person's marks from the marking sheet (marks-v1.json, copied into the evals folder), by lesson id. */
export function readMarks(): Record<string, { correct: string | null; clear: string | null; outside: string | null; note: string }> | null {
  const file = `${RETRIEVAL_DIR}/evals/marks-v1.json`;
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { marks: ReturnType<typeof readMarks> & object }).marks : null;
}
