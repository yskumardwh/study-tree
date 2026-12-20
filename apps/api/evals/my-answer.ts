import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { MY_ANSWER_VERSION, checkMyAnswer, type FoundPage, type MyAnswerCheck } from "../src/check-my-answer.ts";
import { ClaudeProvider } from "../src/claude.ts";
import { RETRIEVAL_DIR, readPage } from "../src/retrieval/common.ts";
import { NotCached, PRICES, logSpend } from "../src/retrieval/bench.ts";
import { readLessons } from "./judge.ts";

/**
 * R2 eval 1 (19 Dec 2026): planted mistakes. For each topic, Sonnet writes a correct student-style answer from the
 * topic's pages, and five copies, each with one sentence changed to carry one kind of mistake. We planted it, so we
 * know where it is: no one has to mark anything. Saved once (my-answer-cases-v1.json); the checks are saved too.
 */

const EVAL_DIR = `${RETRIEVAL_DIR}/evals`;
const CASES_FILE = `${EVAL_DIR}/my-answer-cases-v1.json`;
const RESULTS_FILE = `${EVAL_DIR}/my-answer-${MY_ANSWER_VERSION}.json`;
const WRITER = "claude-sonnet-5-5";
const SONNET = { in: 2 / 1e6, out: 10 / 1e6 };

/** The 6 anatomy topics: the lessons taught on 19 Dec (L01–L06), each with the pages its lesson used. */
export const TOPIC_IDS = ["L01", "L02", "L03", "L04", "L05", "L06"];

export const MISTAKES = {
  "wrong number": "contradicts",
  "swapped cause": "contradicts",
  "wrong term": "contradicts",
  contradiction: "contradicts",
  "outside fact": "not in book",
} as const;
export type MistakeKind = keyof typeof MISTAKES;

const WriteSchema = z.object({
  sentences: z.array(z.string()),
  mistakes: z.array(z.object({ kind: z.enum(Object.keys(MISTAKES) as [MistakeKind, ...MistakeKind[]]), index: z.number().int(), wrong: z.string() })),
});
const WRITE_SYSTEM = [
  "You write practice material for testing an answer checker. You get pages of a textbook and an exam question.",
  "First write a correct answer as a good first-year student would in an exam: 6 to 8 sentences, each stating facts from the pages, in the student's own words, no citations, no headings. Include at least two numbers from the pages.",
  "Then write five mistakes, one of each kind. Each replaces exactly one sentence (index counts from 0) with a version carrying exactly one mistake, keeping the rest of that sentence the same:",
  "\"wrong number\": a number from the pages changed to a wrong one (pick a sentence with a number);",
  "\"swapped cause\": cause and effect reversed, or an increase made a decrease;",
  "\"wrong term\": one technical term swapped for a related wrong one (for example osteoblasts for osteoclasts);",
  "\"contradiction\": a statement the pages clearly contradict;",
  "\"outside fact\": a fact about the topic that is true but appears nowhere on the pages.",
  "Use a different sentence for each mistake where you can.",
].join(" ");

export interface AnswerCase {
  topic: string;
  title: string;
  question: string;
  sentences: string[];
  mistakes: { kind: MistakeKind; index: number; wrong: string }[];
}

const topicPages = (id: string): FoundPage[] => {
  const lesson = readLessons().find((l) => l.id === id)!;
  return lesson.pages.map((p) => ({ label: p.label, materialId: p.materialId, pdfPage: p.pdfPage, text: readPage("anatomy", p.pdfPage).trim() }));
};

export const readAnswerCases = (): AnswerCase[] | null => (existsSync(CASES_FILE) ? (JSON.parse(readFileSync(CASES_FILE, "utf8")) as AnswerCase[]) : null);

/** Writes the answers with Sonnet (paid, once). About $0.03 a topic. */
export async function makeAnswerCases(): Promise<AnswerCase[]> {
  const client = new Anthropic();
  const cases: AnswerCase[] = readAnswerCases() ?? [];
  for (const id of TOPIC_IDS) {
    if (cases.some((c) => c.topic === id)) continue;
    const lesson = readLessons().find((l) => l.id === id)!;
    const question = `Explain ${lesson.title.replace(/\s*\(.*\)$/, "").toLowerCase()}.`;
    const pages = topicPages(id).map((p) => `[${p.label}]\n${p.text}`).join("\n\n---\n\n");
    const res = await client.messages.parse({
      model: WRITER,
      max_tokens: 6000,
      output_config: { effort: "low", format: zodOutputFormat(WriteSchema) },
      system: WRITE_SYSTEM,
      messages: [{ role: "user", content: `${pages}\n\n===== Exam question =====\n${question}` }],
    });
    if (!res.parsed_output) throw new Error(`No answer written for ${id} (stop reason ${res.stop_reason}).`);
    logSpend("Sonnet answer writing", res.usage.input_tokens * SONNET.in + res.usage.output_tokens * SONNET.out);
    const out = res.parsed_output;
    const mistakes = out.mistakes.filter((m) => m.index >= 0 && m.index < out.sentences.length && m.wrong.trim() && m.wrong.trim() !== out.sentences[m.index]!.trim());
    cases.push({ topic: id, title: lesson.title, question, sentences: out.sentences, mistakes });
    writeFileSync(CASES_FILE, JSON.stringify(cases, null, 1));
  }
  return cases;
}

/** The answer for one version: "correct", or a mistake kind with its sentence swapped in. */
export function answerFor(c: AnswerCase, kind: "correct" | MistakeKind): { answer: string; planted: string | null } {
  const m = kind === "correct" ? null : c.mistakes.find((x) => x.kind === kind);
  if (kind !== "correct" && !m) return { answer: "", planted: null };
  const sentences = c.sentences.map((s, i) => (m && i === m.index ? m.wrong : s));
  return { answer: sentences.join(" "), planted: m?.wrong ?? null };
}

/** A claim's pages in the eval: the topic's pages, best word match first (free, no Voyage). */
function rankPages(pages: FoundPage[], claim: string): FoundPage[] {
  const words = [...new Set(claim.toLowerCase().match(/[a-z]{4,}/g) ?? [])];
  const score = (p: FoundPage) => {
    const t = p.text.toLowerCase();
    return words.filter((w) => t.includes(w)).length;
  };
  return [...pages].sort((a, b) => score(b) - score(a)).filter((p) => score(p) > 0);
}

let saved: Record<string, MyAnswerCheck> | null = null;
let claude: ClaudeProvider | null = null;

/** Runs (or reads the saved) check of one answer. */
export async function checkCase(c: AnswerCase, answer: string, paid: boolean): Promise<MyAnswerCheck> {
  saved ??= existsSync(RESULTS_FILE) ? JSON.parse(readFileSync(RESULTS_FILE, "utf8")) : {};
  const key = createHash("sha1").update(MY_ANSWER_VERSION).update(c.question).update(answer).digest("hex");
  if (saved![key]) return saved![key]!;
  if (!paid) throw new NotCached("A my-answer check");
  claude ??= new ClaudeProvider({ model: "claude-sonnet-5-5", effort: "low" });
  const pages = topicPages(c.topic);
  const r = await checkMyAnswer(
    { model: claude, findPages: async (claim) => rankPages(pages, claim) },
    { question: c.question, answer, exam: { kind: "university", name: null, numericals: false } },
  );
  logSpend("Haiku my-answer check", r.usage.inputTokens * PRICES.haikuIn + r.usage.outputTokens * PRICES.haikuOut);
  saved![key] = r;
  writeFileSync(RESULTS_FILE, JSON.stringify(saved, null, 1));
  return r;
}

/** Which claims came from the planted sentence: most of the claim's words are in it. */
export function fromSentence(claim: { quote: string; claim: string }, sentence: string): boolean {
  const s = sentence.toLowerCase();
  if (claim.quote && s.includes(claim.quote.toLowerCase().replace(/\s+/g, " ").trim())) return true;
  const words = claim.claim.toLowerCase().match(/[a-z0-9.]{3,}/g) ?? [];
  return words.length > 0 && words.filter((w) => s.includes(w)).length / words.length >= 0.6;
}
