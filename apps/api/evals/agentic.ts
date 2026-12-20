import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createAgent, tool } from "langchain";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { z } from "zod";
import { pageLabel } from "../src/book.ts";
import { RETRIEVAL_DIR, parseRef, type Question } from "../src/retrieval/common.ts";
import { NotCached, type Bench } from "../src/retrieval/bench.ts";
import { PaidHaiku } from "./langchain-retrievers.ts";

/**
 * R4 (19 Dec 2026): agentic RAG on the bench. Proposal: C:\dev\proposals\2026-12-19-study-tree-r4-agentic-rag.md.
 * Three ways to find the pages, with the same search (E: words + meaning, fused, reranked) underneath:
 *   r4-all    today: E over both books at once
 *   r4-filter Haiku picks the book(s) with structured output, then E searches only those
 *   r4-agent  createAgent, one search tool per book; the agent picks tools and search words, and may split
 * Each run (pages, books, tool calls, usage, time) is saved by method and question, so reruns are free.
 */

export type R4Method = "r4-all" | "r4-filter" | "r4-agent";
export const R4_VERSION = "v1";

/** What each book is about, as a book tool's description would say (in the app: from the book's contents). */
export const BOOKS: Record<string, string> = {
  anatomy:
    "OpenStax Anatomy and Physiology 2e: the human body. Tissues, skin, bones and joints, muscles, nervous system, senses, hormones, blood, heart, blood vessels, lymph and immunity, breathing, digestion, metabolism, kidneys, fluids and acid-base balance, reproduction, development.",
  biology:
    "OpenStax Biology 2e: life in general. Chemistry of life, cells and membranes, energy and enzymes, respiration, photosynthesis, cell signalling and division, genetics and inheritance, DNA, gene expression, biotechnology, evolution, viruses, bacteria, plants, fungi, animal diversity, animal body systems, ecology.",
};

/** The agent sees the start of each page, not the whole page. */
const OPENING_CHARS = 600;
/** The most pages the agent's searches may send on (two parts of four). */
const AGENT_PAGES = 8;

export const FILTER_SYSTEM = [
  "A student asks a question in a study app. Pick which of the student's books should be searched for it.",
  "Pick one book, both books if the question needs both, or none if no book covers the question.",
  "Books:",
  ...Object.entries(BOOKS).map(([id, d]) => `- ${id}: ${d}`),
].join("\n");

export const AGENT_SYSTEM = [
  "You find the pages in a student's books that answer the student's question. You do not answer it yourself.",
  "Use the search tools. Search a book only if the question fits it.",
  "If the question compares things or has several parts, search for each part separately, with search words for that part.",
  "If no book covers the question, do not search.",
  "When you have found pages for every part, or nothing fits, reply with one word: DONE.",
].join("\n");

export const FilterSchema = z.object({
  reason: z.string().describe("One short sentence: what the question is about and which book covers it."),
  books: z.array(z.enum(["anatomy", "biology"])).describe("The books to search; empty if none covers the question."),
});

export interface R4Run {
  refs: string[];
  weak: boolean;
  books: string[];
  searches: { book: string; query: string; refs: string[] }[];
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

const RUNS_FILE = `${RETRIEVAL_DIR}/evals/r4-runs-${R4_VERSION}.json`;

function usageOf(messages: BaseMessage[]): { inputTokens: number; outputTokens: number } {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const m of messages) {
    if (m.getType() !== "ai") continue;
    const u = (m as unknown as { usage_metadata?: { input_tokens?: number; output_tokens?: number } }).usage_metadata;
    inputTokens += u?.input_tokens ?? 0;
    outputTokens += u?.output_tokens ?? 0;
  }
  return { inputTokens, outputTokens };
}

/** opts.model and opts.runsFile: for tests (a fake model, a scratch file). */
export function agenticLab(bench: Pick<Bench, "find" | "lab" | "set">, paid: boolean, opts: { model?: BaseChatModel; runsFile?: string } = {}) {
  const file = opts.runsFile ?? RUNS_FILE;
  const runs: Record<string, R4Run> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const save = () => writeFileSync(file, JSON.stringify(runs, null, 1));
  // Made only when needed: the Anthropic client wants a key even if nothing is called.
  let model: BaseChatModel | null = opts.model ?? null;
  const haiku = (): BaseChatModel => (model ??= new PaidHaiku(paid, false));

  /** E on one scope (a book, or both) for any search words: the same search as the app's. */
  const search = async (scope: string, query: string, id: string) =>
    bench.find({ id, book: scope, kind: "r4", q: query, groups: [] } as Question, "smart-no-terms");

  const opening = (ref: string): string => {
    const { book, pdfPage } = parseRef(ref);
    const text = bench.lab.pages[book]!.find((p) => p.ref === ref)?.text ?? "";
    return `${pageLabel(bench.set.books[book]!.title, pdfPage, null)}\n${text.slice(0, OPENING_CHARS).trim()}`;
  };

  async function all(q: Question): Promise<R4Run> {
    const started = performance.now();
    const r = await search("both", q.q, q.id);
    return { refs: r.refs, weak: r.weak, books: ["anatomy", "biology"], searches: [{ book: "both", query: q.q, refs: r.refs }], inputTokens: 0, outputTokens: 0, ms: performance.now() - started };
  }

  async function filter(q: Question): Promise<R4Run> {
    const started = performance.now();
    const picker = haiku().withStructuredOutput(FilterSchema, { includeRaw: true });
    const out = await picker.invoke([
      { role: "system", content: FILTER_SYSTEM },
      { role: "user", content: q.q },
    ]);
    const books: string[] = [...new Set((out.parsed as z.infer<typeof FilterSchema>).books)];
    const usage = usageOf([out.raw as BaseMessage]);
    if (books.length === 0) return { refs: [], weak: true, books, searches: [], ...usage, ms: performance.now() - started };
    const scope = books.length === 2 ? "both" : books[0]!;
    const r = await search(scope, q.q, q.id);
    return { refs: r.refs, weak: r.weak, books, searches: [{ book: scope, query: q.q, refs: r.refs }], ...usage, ms: performance.now() - started };
  }

  async function agent(q: Question): Promise<R4Run> {
    const started = performance.now();
    const searches: R4Run["searches"] = [];
    const tools = Object.entries(BOOKS).map(([book, about]) =>
      tool(
        async ({ query }: { query: string }) => {
          const r = await search(book, query, `${q.id}:${book}:${query}`);
          searches.push({ book, query, refs: r.refs });
          if (r.refs.length === 0) return "No pages found.";
          return r.refs.map((ref) => opening(ref)).join("\n\n---\n\n") + (r.weak ? "\n\n(Weak match: these pages may not cover it.)" : "");
        },
        {
          name: `search_${book}`,
          description: `Search ${about}`,
          schema: z.object({ query: z.string().describe("Search words for one part of the question, in plain English.") }),
        },
      ),
    );
    const a = createAgent({ model: haiku(), tools, systemPrompt: AGENT_SYSTEM });
    const result = await a.invoke({ messages: [{ role: "user", content: q.q }] }, { recursionLimit: 14 });
    const refs = [...new Set(searches.flatMap((s) => s.refs))].slice(0, AGENT_PAGES);
    const books = [...new Set(searches.map((s) => s.book))];
    return { refs, weak: searches.length === 0, books, searches, ...usageOf(result.messages as BaseMessage[]), ms: performance.now() - started };
  }

  async function find(q: Question, method: R4Method): Promise<R4Run> {
    const key = `${method}:${q.id}`;
    if (runs[key]) return runs[key]!;
    if (!paid && !opts.model && method !== "r4-all") throw new NotCached("A Haiku routing call");
    const run = await { "r4-all": all, "r4-filter": filter, "r4-agent": agent }[method](q);
    runs[key] = run;
    save();
    return run;
  }
  return { find };
}
