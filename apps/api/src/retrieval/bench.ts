import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { CHECK_VERSION, layer2, type Layer2Result, type Sentence, type SentPage } from "../answer-check.ts";
import { PAGE_CHARS, SEARCH_PAGES, SEARCH_SHARE, pageLabel } from "../book.ts";
import { EXTRA_WEIGHT, PageIndex } from "../search.ts";
import { smartRank, type PageRef } from "../smart-search.ts";
import { RETRIEVAL_DIR, readBookPages, readPage, readSet, type Question, type TestSet } from "./common.ts";
import { loadVectors, saveVectors } from "./vector-store.ts";
import { VoyageEmbedder, VoyageReranker, type CallOptions, type Embedder, type InputKind, type Reranker } from "./vectors.ts";

/**
 * R1c (19 Dec 2026): the test bench as a module, for the promptfoo eval suites. It loads the test set's two books,
 * the saved Haiku terms, page vectors and question vectors once, and finds pages two ways:
 *   words  - today's default search (B): word search with Haiku's terms, the app's share rule, up to 4 pages
 *   smart  - Part B (E): the app's own smartRank, with cached question vectors and cached reranks
 * Anything not cached is bought only when paid is true (the eval's --yes); otherwise it throws NotCached.
 */

export class NotCached extends Error {
  constructor(what: string) {
    super(`${what} is not saved yet. Run the eval with --yes to buy it.`);
    this.name = "NotCached";
  }
}

export const EVAL_DIR = `${RETRIEVAL_DIR}/evals`;

/** List prices (19 Dec 2026): voyage-4 $0.06 and rerank-2.5-lite $0.02 per million tokens; Haiku 5.5 $0.10 in, $0.50 out. */
export const PRICES = { embed: 0.06 / 1e6, rerank: 0.02 / 1e6, haikuIn: 0.1 / 1e6, haikuOut: 0.5 / 1e6 };

/** Every paid step adds a line here, so `pnpm eval` can show what a run cost (its providers run in another process). */
export const SPEND_LOG = `${EVAL_DIR}/spend.jsonl`;
export function logSpend(what: string, usd: number): void {
  mkdirSync(EVAL_DIR, { recursive: true });
  appendFileSync(SPEND_LOG, `${JSON.stringify({ at: Date.now(), what, usd })}\n`);
}
const sha = (...parts: string[]): string => {
  const h = createHash("sha1");
  for (const p of parts) h.update(p).update("\u0000");
  return h.digest("hex");
};

/** words: today's default; smart: Part B; smart-no-terms: Part B without Haiku's textbook terms (no Haiku call first). */
export type Method = "words" | "smart" | "smart-no-terms";

export interface Bench {
  set: TestSet;
  questions: Question[];
  /** The pages each method would send Claude for a question, best first. */
  find(q: Question, method: Method): Promise<{ refs: PageRef[]; weak: boolean }>;
  /** The pages as Claude sees them (labels and text cut to PAGE_CHARS). */
  sentPages(refs: PageRef[]): SentPage[];
  /** The Haiku check of an answer against its pages, from the saved checks (the same file the Step 5 runner uses). */
  check(sentences: Sentence[], answer: string, sent: SentPage[]): Promise<Layer2Result>;
  /** Saved answers from Step 5 (answers-v1.json), by question id. */
  answers: Record<string, { answer: string; refs: string[] }>;
  spent(): { voyageTokens: number; claudeUsd: number };
  /** R3: what other retrievers (LangChain's) need: each book's teaching pages and saved vectors, the cached tools. */
  lab: {
    pages: Record<string, { ref: PageRef; text: string }[]>;
    vectors: Record<string, { item: string; vector: Float32Array }[]>;
    embedder: Embedder;
    reranker: Reranker;
  };
}

export function openBench(opts: { paid: boolean }): Bench {
  const set = readSet();
  const terms = JSON.parse(readFileSync(`${RETRIEVAL_DIR}/terms-v1.json`, "utf8")) as Record<string, { terms: string[] }>;
  const books = ["anatomy", "biology"];
  const info = new Map<string, { book: string; pdfPage: number; printed: number | null }>();
  const teaching: Record<string, { materialId: string; pdfPage: number; text: string }[]> = {};
  for (const b of books) {
    teaching[b] = [];
    for (const p of readBookPages(b).pages) {
      if (p.practice) continue;
      info.set(`${b}:${p.pdfPage}`, { book: b, pdfPage: p.pdfPage, printed: p.printed });
      teaching[b]!.push({ materialId: b, pdfPage: p.pdfPage, text: readPage(b, p.pdfPage) });
    }
  }
  teaching.both = [...teaching.anatomy!, ...teaching.biology!];
  const indexes = new Map<string, PageIndex>();
  const indexFor = (scope: string): PageIndex => {
    if (!indexes.has(scope)) indexes.set(scope, new PageIndex(teaching[scope]!));
    return indexes.get(scope)!;
  };
  const textOf = (ref: string): string => {
    const i = info.get(ref);
    return i ? readPage(i.book, i.pdfPage) : "";
  };
  const vectors: Record<string, { item: string; vector: Float32Array }[]> = {};
  for (const b of books) {
    const s = loadVectors(b, "voyage-4", 1024);
    vectors[b] = s.refs.map((r, i) => ({ item: r, vector: s.vectors[i]! }));
  }
  vectors.both = [...vectors.anatomy!, ...vectors.biology!];

  let voyageTokens = 0;
  let claudeUsd = 0;
  mkdirSync(EVAL_DIR, { recursive: true });

  // Question vectors: the ones the runner saved (questions-v1), found by the question's text.
  const qv = loadVectors("questions-v1", "voyage-4", 1024);
  const byText = new Map(set.questions.map((q) => [q.q, q.id]));
  let voyage: VoyageEmbedder | null = null;
  const embedder: Embedder = {
    model: "voyage-4",
    dims: 1024,
    async embed(texts: string[], kind: InputKind, callOpts?: CallOptions) {
      const out: Float32Array[] = [];
      for (const t of texts) {
        const id = byText.get(t) ?? `text:${sha(t)}`;
        const i = qv.refs.indexOf(id);
        if (i >= 0) {
          out.push(qv.vectors[i]!);
          continue;
        }
        if (!opts.paid) throw new NotCached("A question vector");
        voyage ??= new VoyageEmbedder();
        const r = await voyage.embed([t], kind, callOpts);
        voyageTokens += r.tokens;
        logSpend("question vector", r.tokens * PRICES.embed);
        qv.refs.push(id);
        qv.vectors.push(r.vectors[0]!);
        saveVectors("questions-v1", qv);
        out.push(r.vectors[0]!);
      }
      return { vectors: out, tokens: 0 };
    },
  };

  // Reranks: saved by model, question and the candidates' texts, so a change in the candidates asks again.
  const RERANK_FILE = `${EVAL_DIR}/rerank-cache.json`;
  const reranks: Record<string, { index: number; score: number }[]> = existsSync(RERANK_FILE) ? JSON.parse(readFileSync(RERANK_FILE, "utf8")) : {};
  let voyageRerank: VoyageReranker | null = null;
  const reranker: Reranker = {
    model: "rerank-2.5-lite",
    async rerank(query: string, documents: string[]) {
      const k = sha("rerank-2.5-lite", query, ...documents.map((d) => sha(d)));
      if (reranks[k]) return { order: reranks[k]!, tokens: 0 };
      if (!opts.paid) throw new NotCached("A rerank");
      voyageRerank ??= new VoyageReranker();
      const r = await voyageRerank.rerank(query, documents);
      voyageTokens += r.tokens;
      logSpend("rerank", r.tokens * PRICES.rerank);
      reranks[k] = r.order;
      writeFileSync(RERANK_FILE, JSON.stringify(reranks));
      return r;
    },
  };

  const find = async (q: Question, method: Method): Promise<{ refs: PageRef[]; weak: boolean }> => {
    const useTerms = method !== "smart-no-terms";
    const hits = indexFor(q.book).search(q.q, useTerms ? (terms[q.id]?.terms ?? []).join(", ") : "", method === "words" ? SEARCH_PAGES : 30, EXTRA_WEIGHT);
    if (method === "words") {
      const best = hits[0]?.score ?? 0;
      return { refs: hits.filter((h) => h.score >= best * SEARCH_SHARE).map((h) => `${h.page.materialId}:${h.page.pdfPage}`), weak: false };
    }
    const r = await smartRank({
      question: q.q,
      wordHits: hits.map((h) => ({ ref: `${h.page.materialId}:${h.page.pdfPage}`, score: h.score })),
      vectors: vectors[q.book]!,
      textOf,
      tools: { embedder, reranker },
      limit: SEARCH_PAGES,
      timeoutMs: 60_000,
    });
    if (!r.reranked) throw new NotCached("A rerank");
    return { refs: r.refs, weak: r.weak };
  };

  const sentPages = (refs: PageRef[]): SentPage[] =>
    refs.map((ref) => {
      const i = info.get(ref)!;
      return { label: pageLabel(set.books[i.book]!.title, i.pdfPage, i.printed), text: readPage(i.book, i.pdfPage).slice(0, PAGE_CHARS).trim() };
    });

  // Checks: the Step 5 runner's file and key, so checks it already bought are reused.
  const CHECKS_FILE = `${RETRIEVAL_DIR}/answer-checks-${CHECK_VERSION}.json`;
  const checks: Record<string, Layer2Result> = existsSync(CHECKS_FILE) ? JSON.parse(readFileSync(CHECKS_FILE, "utf8")) : {};
  let client: Anthropic | null = null;
  const check = async (sentences: Sentence[], answer: string, sent: SentPage[]): Promise<Layer2Result> => {
    // The Step 5 runner's key (answer + labels), plus the page text when a page is longer than the old 4,000-character
    // cut: a check made on a cut page must not be reused for the whole page.
    const base = createHash("sha1").update(answer).update(sent.map((p) => p.label).join("|")).digest("hex");
    const k = sent.some((p) => p.text.length > 4000) ? `${base}:${createHash("sha1").update(sent.map((p) => p.text).join("\u0000")).digest("hex")}` : base;
    if (checks[k]) return checks[k]!;
    if (!opts.paid) throw new NotCached("A Haiku check");
    client ??= new Anthropic();
    const r = await layer2(client, sentences, sent);
    const usd = r.inputTokens * PRICES.haikuIn + r.outputTokens * PRICES.haikuOut;
    claudeUsd += usd;
    logSpend("Haiku check", usd);
    checks[k] = r;
    writeFileSync(CHECKS_FILE, JSON.stringify(checks));
    return r;
  };

  const ANSWERS_FILE = `${RETRIEVAL_DIR}/answers-v1.json`;
  const answers = existsSync(ANSWERS_FILE) ? (JSON.parse(readFileSync(ANSWERS_FILE, "utf8")) as Bench["answers"]) : {};

  return {
    set,
    questions: set.questions,
    find,
    sentPages,
    check,
    answers,
    spent: () => ({ voyageTokens, claudeUsd }),
    lab: {
      pages: Object.fromEntries([...books, "both"].map((b) => [b, teaching[b]!.map((p) => ({ ref: `${p.materialId}:${p.pdfPage}`, text: p.text }))])),
      vectors,
      embedder,
      reranker,
    },
  };
}
