import type { Db } from "./db.ts";
import { traced } from "./tracing.ts";
import { PAGE_CHARS } from "./book.ts";
import { FakeEmbedder, FakeReranker, fuse, topK, VoyageEmbedder, VoyageReranker, type Embedder, type Reranker } from "./retrieval/vectors.ts";

/**
 * Part B (19 Dec 2026): smarter search, method E from the RAG learning log, in the app.
 * Word search (with Haiku's textbook terms) and meaning search each find 30 pages; the two lists are merged by
 * reciprocal rank fusion; a reranker reads the top 20 with the question and picks the best. On the 57-question test
 * set this put the right page in the top 3 for 53 questions (word search alone: 50) and sent it to Claude for 55 (51).
 *
 * Each teaching page is sent to Voyage once and its vector kept in page_vectors, with the model's name, so a new model
 * re-embeds instead of mixing. A question is embedded each time (a fraction of a cent). Anything that fails or takes
 * longer than SMART_TIMEOUT_MS falls back to word search: a question never waits on Voyage for long.
 */

/** Per list: as many as the test runner fetched. */
export const SMART_FETCH = 30;
/** How many merged pages the reranker reads. */
export const RERANK_POOL = 20;
/** One limit for the question's vector and the reranker together. */
export const SMART_TIMEOUT_MS = 3000;
/**
 * Step 1's "not in the book" signal: the best page's meaning similarity under this, and no strong word match. On the
 * test set it caught 4 of 4 off-topic questions and no real ones.
 */
export const WEAK_SIMILARITY = 0.45;
export const WEAK_WORDS = 15;
/** Pages per request to Voyage: about 48,000 tokens, well inside its limits (as in embed-books.ts). */
export const EMBED_BATCH = 48;
/** voyage-4 list price per million tokens, after the free 200 million (MongoDB docs, checked 18 Dec 2026). */
export const VOYAGE_PRICE_PER_M = 0.06;

export interface MeaningTools {
  embedder: Embedder;
  reranker: Reranker;
}

/** Voyage when VOYAGE_API_KEY is set; the free stand-ins with EMBEDDER=fake (browser tests); otherwise none. */
export function meaningToolsFrom(env: NodeJS.ProcessEnv): MeaningTools | null {
  if (env.EMBEDDER === "fake") return { embedder: new FakeEmbedder(), reranker: new FakeReranker() };
  if (!env.VOYAGE_API_KEY) return null;
  return { embedder: new VoyageEmbedder("voyage-4", env.VOYAGE_API_KEY), reranker: new VoyageReranker("rerank-2.5-lite", env.VOYAGE_API_KEY) };
}

export const SMART_SETTING = "smart_search";

export async function smartSearchOn(db: Db): Promise<boolean> {
  const res = await db.query<{ value: string }>("SELECT value FROM settings WHERE key = $1", [SMART_SETTING]);
  return res.rows[0]?.value === "on";
}

export async function setSmartSearch(db: Db, on: boolean): Promise<void> {
  await db.query(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [SMART_SETTING, on ? "on" : "off"],
  );
}

export const toBytes = (v: Float32Array): Uint8Array => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
/** A copy, so the numbers sit on a fresh, aligned buffer. */
export const fromBytes = (b: Uint8Array): Float32Array => new Float32Array(Uint8Array.from(b).buffer);

/** The teaching pages of a subject's read books that have text: what search looks at, and what gets a vector. */
async function teachingPages(db: Db, subjectId: string): Promise<{ material_id: string; pdf_page: number; text: string }[]> {
  const res = await db.query<{ material_id: string; pdf_page: number; text: string }>(
    `SELECT mp.material_id, mp.pdf_page, mp.text
       FROM material_pages mp JOIN materials m ON m.id = mp.material_id
      WHERE m.subject_id = $1 AND m.status = 'ready' AND NOT mp.practice AND btrim(mp.text) <> ''
      ORDER BY mp.material_id, mp.pdf_page`,
    [subjectId],
  );
  return res.rows;
}

export interface PrepareState {
  pages: number;
  embedded: number;
  /** Pages still to send, and their rough size (4 characters a token). */
  todo: number;
  tokens: number;
}

/** How far a subject's books are prepared for smarter search with this model. Free: nothing is sent. */
export async function prepareState(db: Db, subjectId: string, model: string): Promise<PrepareState> {
  const pages = await teachingPages(db, subjectId);
  const have = await embeddedRefs(db, subjectId, model);
  const todo = pages.filter((p) => !have.has(`${p.material_id}:${p.pdf_page}`));
  const chars = todo.reduce((n, p) => n + p.text.length, 0);
  return { pages: pages.length, embedded: pages.length - todo.length, todo: todo.length, tokens: Math.round(chars / 4) };
}

async function embeddedRefs(db: Db, subjectId: string, model: string): Promise<Set<string>> {
  const res = await db.query<{ material_id: string; pdf_page: number }>(
    `SELECT pv.material_id, pv.pdf_page FROM page_vectors pv JOIN materials m ON m.id = pv.material_id
      WHERE m.subject_id = $1 AND pv.model = $2`,
    [subjectId, model],
  );
  return new Set(res.rows.map((r) => `${r.material_id}:${r.pdf_page}`));
}

/**
 * Sends the pages that have no vector yet to the embedder, a batch at a time, saving each batch, so a stopped run
 * picks up where it left off and nothing is paid for twice. Returns the pages done and the tokens used.
 */
export async function preparePages(db: Db, subjectId: string, embedder: Embedder): Promise<{ embedded: number; tokens: number }> {
  const have = await embeddedRefs(db, subjectId, embedder.model);
  const todo = (await teachingPages(db, subjectId)).filter((p) => !have.has(`${p.material_id}:${p.pdf_page}`));
  let tokens = 0;
  for (let i = 0; i < todo.length; i += EMBED_BATCH) {
    const batch = todo.slice(i, i + EMBED_BATCH);
    const r = await embedder.embed(batch.map((p) => p.text), "document");
    tokens += r.tokens;
    await db.transaction(async (tx) => {
      for (const [j, p] of batch.entries()) {
        await tx.query(
          `INSERT INTO page_vectors (material_id, pdf_page, model, dims, vector) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (material_id, pdf_page, model) DO NOTHING`,
          [p.material_id, p.pdf_page, embedder.model, embedder.dims, toBytes(r.vectors[j]!)],
        );
      }
    });
  }
  return { embedded: todo.length, tokens };
}

export type PageRef = string; // "<material id>:<pdf page>"

/** A subject's page vectors for one model (teaching pages of read books only). */
export async function loadPageVectors(db: Db, subjectId: string, model: string): Promise<{ item: PageRef; vector: Float32Array }[]> {
  const res = await db.query<{ material_id: string; pdf_page: number; vector: Uint8Array }>(
    `SELECT pv.material_id, pv.pdf_page, pv.vector
       FROM page_vectors pv
       JOIN materials m ON m.id = pv.material_id
       JOIN material_pages mp ON mp.material_id = pv.material_id AND mp.pdf_page = pv.pdf_page
      WHERE m.subject_id = $1 AND m.status = 'ready' AND pv.model = $2 AND NOT mp.practice`,
    [subjectId, model],
  );
  return res.rows.map((r) => ({ item: `${r.material_id}:${r.pdf_page}`, vector: fromBytes(r.vector) }));
}

export interface SmartInput {
  question: string;
  /** Word search's hits (question plus terms), best first. */
  wordHits: { ref: PageRef; score: number }[];
  vectors: { item: PageRef; vector: Float32Array }[];
  textOf: (ref: PageRef) => string;
  tools: MeaningTools;
  limit: number;
  timeoutMs?: number;
}

export interface SmartResult {
  refs: PageRef[];
  /** The best page's meaning similarity and the best word score, for the weak-match signal. */
  bestSimilarity: number;
  bestWords: number;
  weak: boolean;
  /** False when the reranker failed and the merged order was used instead. */
  reranked: boolean;
}

/**
 * Method E: word hits and meaning hits merged by rank, then reranked. Throws when the question can't be embedded in
 * time (the caller falls back to word search); a failed rerank keeps the merged order.
 */
/** R1a: a "smarter search" step in the trace (Voyage's embed and rerank inside it). */
export const smartRank = traced("smarter search", smartRankNow, {
  inputs: (input) => ({ question: input.question, wordHits: input.wordHits.length, vectors: input.vectors.length }),
  outputs: (r) => ({ refs: r.refs, bestSimilarity: r.bestSimilarity, bestWords: r.bestWords, weak: r.weak, reranked: r.reranked }),
});

async function smartRankNow(input: SmartInput): Promise<SmartResult> {
  const signal = AbortSignal.timeout(input.timeoutMs ?? SMART_TIMEOUT_MS);
  const q = await input.tools.embedder.embed([input.question], "query", { signal, retries: 0 });
  const meaning = topK(q.vectors[0]!, input.vectors, SMART_FETCH);
  const words = input.wordHits.slice(0, SMART_FETCH);
  const merged = fuse([words.map((w) => w.ref), meaning.map((m) => m.item)]).map((f) => f.key);
  const pool = merged.slice(0, RERANK_POOL);
  let order = pool;
  let reranked = false;
  if (pool.length > 1) {
    try {
      const r = await input.tools.reranker.rerank(input.question, pool.map((ref) => input.textOf(ref).slice(0, PAGE_CHARS)), { signal, retries: 0 });
      order = r.order.map((o) => pool[o.index]!);
      reranked = true;
    } catch {
      // The merged order is still better than word search alone (method D on the test set).
    }
  }
  const bestSimilarity = meaning[0]?.score ?? 0;
  const bestWords = words[0]?.score ?? 0;
  return {
    refs: order.slice(0, input.limit),
    bestSimilarity,
    bestWords,
    weak: bestSimilarity < WEAK_SIMILARITY && bestWords < WEAK_WORDS,
    reranked,
  };
}
