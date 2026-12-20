import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { z } from "zod";
import { SEARCH_PAGES } from "../src/book.ts";
import { EXTRA_WEIGHT, PageIndex } from "../src/search.ts";
import { smartRank } from "../src/smart-search.ts";
import { EVAL_DIR, NotCached, openBench, type Bench } from "../src/retrieval/bench.ts";
import { readBookPages, readPage, type Question } from "../src/retrieval/common.ts";
import { loadVectors } from "../src/retrieval/vector-store.ts";
import { readGraphQuestions } from "./graphrag.ts";
import { PaidHaiku } from "./langchain-retrievers.ts";

/**
 * R5 follow-up (20 Dec 2026): "search each part". The graph's real strength was seeing that a question names
 * separate things and finding a page for each; today's search (E) found every part of only 2 of the bench's 6
 * two-part questions. Here, without a graph:
 *   1. Haiku lists the separate things the question asks about (one search query each).
 *   2. One thing: E as today, unchanged. Two or more: E for each part, all at once; their pages taken in turn, up to
 *      the same 4 pages E sends.
 * Rules fixed before any run. Also run on the single-topic bench questions, to see whether Haiku splits what it
 * shouldn't (that costs only the Haiku call unless it does split).
 *
 *   tsx evals/search-parts.ts         free: from saved splits and caches; says what is missing
 *   tsx evals/search-parts.ts --yes   buys what is missing for the 24 two-part questions (about 1–2 cents)
 *   add --all                        also the 57 one-part bench questions (about 1 cent more)
 */

export const PARTS_VERSION = "v1";
const SPLITS_FILE = `${EVAL_DIR}/parts-splits-${PARTS_VERSION}.json`;
const RESULTS_FILE = `${EVAL_DIR}/search-parts-${PARTS_VERSION}.json`;

export const SPLIT_SYSTEM = [
  "A student asks a question in a study app. Before searching the student's textbook, list the separate things the question asks about.",
  "If it compares two or more things, or asks how two or more things work together, give one short search query for each thing, keeping the question's context (for 'Compare how cardiac and skeletal muscle contract': 'cardiac muscle contraction' and 'skeletal muscle contraction').",
  "If it asks about one thing, give exactly one query: the question itself.",
  "At most 3 queries.",
].join("\n");

export const SplitSchema = z.object({
  queries: z.array(z.string()).min(1).max(3).describe("One search query per separate thing the question asks about."),
});

/** The parts' pages taken in turn (each part's best first), without repeats, up to the limit. */
export function mergeParts(lists: string[][], limit = SEARCH_PAGES): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const r = l[i];
      if (r && !out.includes(r) && out.length < limit) out.push(r);
    }
  }
  return out;
}

type Split = { queries: string[]; inputTokens: number; outputTokens: number; ms: number };

/** Haiku's split of a question, saved by the question's text so a rerun costs nothing. */
export function splitter(paid: boolean, opts: { model?: BaseChatModel; file?: string } = {}) {
  const file = opts.file ?? SPLITS_FILE;
  const saved: Record<string, Split> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  let model: BaseChatModel | null = opts.model ?? null;
  return async (question: string): Promise<Split> => {
    if (saved[question]) return saved[question]!;
    if (!paid && !opts.model) throw new NotCached("A Haiku split");
    model ??= new PaidHaiku(paid, false);
    const started = performance.now();
    const out = await model.withStructuredOutput(SplitSchema, { includeRaw: true }).invoke([
      { role: "system", content: SPLIT_SYSTEM },
      { role: "user", content: question },
    ]);
    const u = (out.raw as BaseMessage & { usage_metadata?: { input_tokens?: number; output_tokens?: number } }).usage_metadata;
    const queries = [...new Set((out.parsed as z.infer<typeof SplitSchema>).queries.map((s) => s.trim()).filter(Boolean))];
    saved[question] = { queries: queries.length ? queries : [question], inputTokens: u?.input_tokens ?? 0, outputTokens: u?.output_tokens ?? 0, ms: performance.now() - started };
    writeFileSync(file, JSON.stringify(saved, null, 1));
    return saved[question]!;
  };
}

/** E on the CS book (as in graphrag.ts): its teaching pages, the vectors copied from the app. */
function csSearch(bench: Bench) {
  const pages = readBookPages("cs").pages.filter((p) => !p.practice).map((p) => ({ materialId: "cs", pdfPage: p.pdfPage, text: readPage("cs", p.pdfPage) }));
  const index = new PageIndex(pages);
  const text = new Map(pages.map((p) => [`cs:${p.pdfPage}`, p.text]));
  const store = loadVectors("cs", "voyage-4", 1024);
  const vectors = store.refs.map((r, i) => ({ item: r, vector: store.vectors[i]! }));
  return async (query: string, terms: string[]): Promise<string[]> => {
    const r = await smartRank({
      question: query,
      wordHits: index.search(query, terms.join(", "), 30, EXTRA_WEIGHT).map((h) => ({ ref: `${h.page.materialId}:${h.page.pdfPage}`, score: h.score })),
      vectors,
      textOf: (ref) => text.get(ref) ?? "",
      tools: { embedder: bench.lab.embedder, reranker: bench.lab.reranker },
      limit: SEARCH_PAGES,
      timeoutMs: 60_000,
    });
    if (!r.reranked) throw new NotCached("A rerank");
    return r.refs;
  };
}

interface Row { id: string; set: string; parts: number; queries: string[]; E: string[]; split: string[]; both: string[]; groups: string[][]; splitMs: number; partsMs: number }

async function main() {
  const paid = process.argv.includes("--yes");
  const bench = openBench({ paid });
  const split = splitter(paid);
  const cs = csSearch(bench);
  const csTerms = JSON.parse(readFileSync(`${EVAL_DIR}/graph-terms-v1.json`, "utf8")) as Record<string, string[]>;

  const work: { set: string; q: Question; e: () => Promise<string[]>; part: (query: string, i: number) => Promise<string[]> }[] = [
    ...bench.questions.map((q) => ({
      set: q.groups.length > 1 ? "bench, two or more parts" : "bench, one part",
      q,
      e: async () => (await bench.find(q, "smart")).refs,
      part: async (query: string, i: number) => (await bench.find({ ...q, id: `${q.id}:part${i}`, q: query } as Question, "smart-no-terms")).refs,
    })),
    ...readGraphQuestions().map((q) => ({
      set: "CS, two parts",
      q,
      e: () => cs(q.q, csTerms[q.id] ?? []),
      part: (query: string) => cs(query, []),
    })),
  ];

  // --all adds the one-part bench questions (does Haiku split what it shouldn't?); without it, the 24 two-part ones.
  const todo = process.argv.includes("--all") ? work : work.filter((w) => w.set !== "bench, one part");
  const rows: Row[] = [];
  try {
    for (const w of todo) {
      const s = await split(w.q.q);
      const E = await w.e();
      let refs = E;
      let both = E;
      let partsMs = 0;
      if (s.queries.length > 1) {
        const started = performance.now();
        const lists = await Promise.all(s.queries.map((query, i) => w.part(query, i)));
        partsMs = performance.now() - started;
        refs = mergeParts(lists);
        // Added after seeing the first run (not fixed before it): the whole question's search first, then the parts.
        both = mergeParts([E, ...lists]);
      }
      rows.push({ id: w.q.id, set: w.set, parts: s.queries.length, queries: s.queries, E, split: refs, both, groups: w.q.groups, splitMs: s.ms, partsMs });
    }
  } catch (e) {
    if (e instanceof NotCached) {
      console.log(`${e.message} is not saved. Run with --yes to buy what is missing (about 1–2 cents).`);
      return;
    }
    throw e;
  }

  const covered = (r: Row, refs: string[]) => r.groups.length > 0 && refs.some((x) => r.groups.flat().includes(x));
  const every = (r: Row, refs: string[]) => r.groups.length > 0 && r.groups.every((g) => g.some((x) => refs.includes(x)));
  const first = (r: Row, refs: string[]) => r.groups.length > 0 && r.groups.flat().includes(refs[0] ?? "");
  const summary: Record<string, Record<string, string | number>> = {};
  for (const set of ["bench, one part", "bench, two or more parts", "CS, two parts"]) {
    const rs = rows.filter((r) => r.set === set);
    const inBook = rs.filter((r) => r.groups.length > 0);
    const name = { E: "E today", split: "search each part", both: "question + parts (idea after run 1)" };
    for (const m of ["E", "split", "both"] as const) {
      summary[`${set}: ${name[m]}`] = {
        questions: inBook.length,
        "split by Haiku": m === "E" ? "–" : rs.filter((r) => r.parts > 1).length,
        "right page first": inBook.filter((r) => first(r, r[m])).length,
        "right page sent": inBook.filter((r) => covered(r, r[m])).length,
        "every part sent": set === "bench, one part" ? "–" : inBook.filter((r) => every(r, r[m])).length,
      };
      if (!rs.length) delete summary[`${set}: ${name[m]}`];
    }
  }
  console.table(summary);
  for (const r of rows.filter((r) => r.parts > 1 && r.set !== "CS, two parts")) {
    console.log(`${r.id} (${r.set}): ${r.queries.join(" | ")}\n   E ${r.E.join(" ")}  every part ${every(r, r.E) ? 1 : 0}\n   split ${r.split.join(" ")}  every part ${every(r, r.split) ? 1 : 0}`);
  }
  const ms = rows.filter((r) => r.splitMs > 0).map((r) => r.splitMs).sort((a, b) => a - b);
  const pms = rows.filter((r) => r.partsMs > 0).map((r) => r.partsMs).sort((a, b) => a - b);
  console.log(`\nHaiku split: middle ${Math.round(ms[Math.floor(ms.length / 2)] ?? 0)} ms (from the run that bought them). Part searches, in parallel: middle ${Math.round(pms[Math.floor(pms.length / 2)] ?? 0)} ms (only real when bought, not from caches).`);
  writeFileSync(RESULTS_FILE, JSON.stringify({ version: PARTS_VERSION, at: new Date().toISOString(), summary, rows }, null, 1));
  console.log(`Saved ${RESULTS_FILE}. Voyage tokens bought this run: ${bench.spent().voyageTokens}.`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("evals/search-parts.ts")) await main();
