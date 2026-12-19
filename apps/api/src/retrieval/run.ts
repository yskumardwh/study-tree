import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { SEARCH_PAGES, SEARCH_SHARE } from "../book.ts";
import { createProvider } from "../provider.ts";
import { EXTRA_WEIGHT, PageIndex } from "../search.ts";
import { FakeEmbedder, VoyageEmbedder, VoyageReranker, fuse, topK } from "./vectors.ts";
import { loadVectors, saveVectors } from "./vector-store.ts";
import { bookPieces, searchText, type Piece } from "./pieces.ts";
import { RETRIEVAL_DIR, parseRef, readBookPages, readPage, readSet, type Question } from "./common.ts";

/**
 * Scores search methods on the retrieval test set (RAG learning, Step 0 onwards).
 *   tsx --env-file-if-exists=../../.env src/retrieval/run.ts [--methods A,B0,B] [--yes]
 *
 * Methods (more are added in later steps):
 *   A   plain word search (BM25) over every page, the student's words only
 *   B0  practice pages skipped, the student's words only (today's app without Haiku)
 *   B   today's app: practice pages skipped, plus Haiku's textbook terms at EXTRA_WEIGHT
 *   C   meaning search: voyage-4 vectors, question vs page, dot product (needs embed-books.ts first)
 *   D   B and C merged by reciprocal rank fusion (k = 60), each fetching 30 pages
 *   E   D's top 20 reordered by a reranker (rerank-2.5-lite; --reranker rerank-2.5 for the larger one)
 *   F   D on pieces (Step 3): word and meaning search over ~430-character pieces with their headings, fused, then
 *       each page ranked by its best piece; Claude still gets whole pages
 *   P   B on pieces: word search with Haiku's terms over pieces, pages ranked by their best piece (free)
 *   G   F's top 20 pieces reordered by the reranker, then mapped to pages
 *   --fake uses free fake vectors for C and D, to test the plumbing only
 *
 * B needs Haiku's terms. They're asked for once and saved in data/retrieval-set/terms-v1.json, so later runs reuse
 * them for free. Without --yes nothing is bought: B runs only if every question already has saved terms.
 *
 * Each question searches its own book; "both" questions search both books together. A second run searches both
 * books for every question, to see whether the other book crowds the right pages out.
 */
const args = process.argv.slice(2);
const methods = (args.find((a, i) => args[i - 1] === "--methods") ?? "A,B0,B").split(",");
const paid = args.includes("--yes");
const set = readSet();
const SUBJECT: Record<string, string> = { anatomy: "Anatomy and Physiology", biology: "Biology", both: "Anatomy, Physiology and Biology" };

// ---------- Pages and indexes ----------

interface Page { materialId: string; pdfPage: number; text: string; practice: boolean }
const pagesOf = (book: string): Page[] =>
  readBookPages(book).pages.map((p) => ({ materialId: book, pdfPage: p.pdfPage, text: readPage(book, p.pdfPage), practice: p.practice }));
const allPages: Record<string, Page[]> = { anatomy: pagesOf("anatomy"), biology: pagesOf("biology") };
allPages.both = [...allPages.anatomy!, ...allPages.biology!];
const practice = new Set(allPages.both!.filter((p) => p.practice).map((p) => `${p.materialId}:${p.pdfPage}`));

const indexes = new Map<string, PageIndex>();
function indexFor(scope: string, skipPractice: boolean): PageIndex {
  const key = `${scope}:${skipPractice}`;
  let index = indexes.get(key);
  if (!index) {
    index = new PageIndex(allPages[scope]!.filter((p) => !skipPractice || !p.practice));
    indexes.set(key, index);
  }
  return index;
}

// ---------- Haiku's terms (method B), saved once ----------

const TERMS_FILE = `${RETRIEVAL_DIR}/terms-v1.json`;
type SavedTerms = Record<string, { terms: string[]; model: string | null; inputTokens: number; outputTokens: number }>;
const saved: SavedTerms = existsSync(TERMS_FILE) ? (JSON.parse(readFileSync(TERMS_FILE, "utf8")) as SavedTerms) : {};
const missing = set.questions.filter((q) => !saved[q.id]);
let spent = 0;
const PRICE: Record<string, [number, number]> = { "claude-haiku-5-5": [0.1, 0.5] };
if (methods.includes("B") && missing.length) {
  if (!paid) {
    console.log(`Method B skipped: ${missing.length} questions have no saved Haiku terms. Run again with --yes to buy them once (about $0.004).`);
    methods.splice(methods.indexOf("B"), 1);
  } else {
    const provider = await createProvider({ ...process.env, PROVIDER: "claude" });
    for (const q of missing) {
      const r = await provider.searchTerms({ subject: SUBJECT[q.book] ?? "", question: q.q });
      saved[q.id] = { terms: r.terms, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
      const p = (r.model ? PRICE[r.model] : undefined) ?? [0, 0];
      spent += (r.inputTokens * p[0] + r.outputTokens * p[1]) / 1e6;
      console.log(`terms ${q.id}: ${r.terms.join(", ")}`);
    }
    writeFileSync(TERMS_FILE, JSON.stringify(saved, null, 1));
  }
}

// ---------- Vectors for pages, pieces and questions (methods C to G) ----------

const PAGE_METHODS = ["C", "D", "E"];
const PIECE_METHODS = ["F", "G"];
/** P (word search on pieces) needs pieces but no vectors. */
const needPieces = (): boolean => methods.some((m) => PIECE_METHODS.includes(m) || m === "P");
const fakeVectors = args.includes("--fake");
const vModel = fakeVectors ? "fake" : "voyage-4";
const vDims = fakeVectors ? 256 : 1024;
type Vectors = { item: string; vector: Float32Array }[];
const pageVectors: Record<string, Vectors> = {};
const pieceVectors: Record<string, Vectors> = {};
const queryVectors = new Map<string, Float32Array>();
const dropMethods = (list: string[], why: string): void => {
  const gone = list.filter((m) => methods.includes(m));
  if (!gone.length) return;
  console.log(`Methods ${gone.join(", ")} skipped: ${why}`);
  for (const m of gone) methods.splice(methods.indexOf(m), 1);
};
function loadSet(name: (book: string) => string, into: Record<string, Vectors>): boolean {
  for (const book of ["anatomy", "biology"]) {
    const s = loadVectors(name(book), vModel, vDims);
    into[book] = s.refs.map((ref, i) => ({ item: ref, vector: s.vectors[i]! }));
  }
  into.both = [...into.anatomy!, ...into.biology!];
  return into.anatomy!.length > 0 && into.biology!.length > 0;
}
if (methods.some((m) => PAGE_METHODS.includes(m)) && !loadSet((b) => b, pageVectors))
  dropMethods(PAGE_METHODS, `no ${vModel} page vectors yet. Run embed-books.ts first.`);
if (methods.some((m) => PIECE_METHODS.includes(m)) && !loadSet((b) => `${b}-pieces`, pieceVectors))
  dropMethods(PIECE_METHODS, `no ${vModel} piece vectors yet. Run embed-books.ts --pieces first.`);
if (methods.some((m) => PAGE_METHODS.includes(m) || PIECE_METHODS.includes(m))) {
  const qs = loadVectors("questions-v1", vModel, vDims);
  qs.refs.forEach((id, i) => queryVectors.set(id, qs.vectors[i]!));
  const todo = set.questions.filter((q) => !queryVectors.has(q.id));
  if (todo.length && !paid && !fakeVectors) {
    dropMethods([...PAGE_METHODS, ...PIECE_METHODS], `${todo.length} questions have no ${vModel} vectors. Run again with --yes (a few cents at most).`);
  } else if (todo.length) {
    const embedder = fakeVectors ? new FakeEmbedder() : new VoyageEmbedder();
    const r = await embedder.embed(todo.map((q) => q.q), "query");
    todo.forEach((q, i) => {
      qs.refs.push(q.id);
      qs.vectors.push(r.vectors[i]!);
      queryVectors.set(q.id, r.vectors[i]!);
    });
    saveVectors("questions-v1", qs);
    console.log(`question vectors: ${todo.length} embedded, ${r.tokens} tokens`);
  }
}

// ---------- Pieces (Step 3): searched like pages, then mapped back to their pages ----------

const piecesOf: Record<string, Piece[]> = {};
const pieceById = new Map<string, Piece>();
if (needPieces()) {
  for (const book of ["anatomy", "biology"]) {
    piecesOf[book] = bookPieces(book);
    for (const p of piecesOf[book]!) pieceById.set(p.id, p);
  }
  piecesOf.both = [...piecesOf.anatomy!, ...piecesOf.biology!];
}
const pieceIndexes = new Map<string, PageIndex>();
function pieceIndexFor(scope: string): PageIndex {
  let index = pieceIndexes.get(scope);
  if (!index) {
    // PageIndex wants pages; each piece goes in as a "page" whose number is its place in the list.
    index = new PageIndex(piecesOf[scope]!.map((p, i) => ({ materialId: scope, pdfPage: i, text: searchText(p) })));
    pieceIndexes.set(scope, index);
  }
  return index;
}
/** Pages in the order their first piece appears: a page is as good as its best piece. */
function toPages(pieces: { ref: string; score: number }[]): { ref: string; score: number }[] {
  const seen = new Set<string>();
  const out: { ref: string; score: number }[] = [];
  for (const p of pieces) {
    const page = pieceById.get(p.ref)!.page;
    if (seen.has(page)) continue;
    seen.add(page);
    out.push({ ref: page, score: p.score });
  }
  return out;
}

// ---------- Searching and scoring ----------

interface Result { q: Question; top: { ref: string; score: number }[]; rank: number; groupsFound: number; sent: boolean }
type Ranked = { ref: string; score: number }[];
const termsOf = (q: Question): string => (saved[q.id]?.terms ?? []).join(", ");

function wordSearch(method: string, q: Question, scope: string, limit: number): Ranked {
  const index = indexFor(scope, method !== "A");
  const extra = method === "B" || method === "D" ? termsOf(q) : "";
  return index.search(q.q, extra, limit, EXTRA_WEIGHT).map(({ page, score }) => ({ ref: `${page.materialId}:${page.pdfPage}`, score }));
}
const meaningSearch = (q: Question, scope: string, limit: number): Ranked =>
  topK(queryVectors.get(q.id)!, pageVectors[scope]!, limit).map(({ item, score }) => ({ ref: item, score }));
const pieceWordSearch = (q: Question, scope: string, limit: number): Ranked =>
  pieceIndexFor(scope).search(q.q, termsOf(q), limit, EXTRA_WEIGHT).map(({ page, score }) => ({ ref: piecesOf[scope]![page.pdfPage]!.id, score }));
const pieceMeaningSearch = (q: Question, scope: string, limit: number): Ranked =>
  topK(queryVectors.get(q.id)!, pieceVectors[scope]!, limit).map(({ item, score }) => ({ ref: item, score }));

/** Word and meaning search merged by reciprocal rank fusion: pages (D) or pieces (F). Each list fetches `fetch`. */
function fused(kind: "pages" | "pieces", q: Question, scope: string, fetch: number): Ranked {
  const lists =
    kind === "pages"
      ? [wordSearch("B", q, scope, fetch), meaningSearch(q, scope, fetch)]
      : [pieceWordSearch(q, scope, fetch), pieceMeaningSearch(q, scope, fetch)];
  return fuse(lists.map((l) => l.map((t) => t.ref))).map(({ key, score }) => ({ ref: key, score }));
}
/** Pieces fetch more than pages: one page can hold many of the best pieces. */
const PIECE_FETCH = 100;

function run(method: string, q: Question, scope: string): Result {
  let top: Ranked;
  if (method === "C") top = meaningSearch(q, scope, 10);
  else if (method === "D") top = fused("pages", q, scope, 30).slice(0, 10);
  else if (method === "E") top = (reranked.get(rerankKey("E", q, scope)) ?? []).slice(0, 10);
  else if (method === "P") top = toPages(pieceWordSearch(q, scope, PIECE_FETCH)).slice(0, 10);
  else if (method === "F") top = toPages(fused("pieces", q, scope, PIECE_FETCH)).slice(0, 10);
  else if (method === "G") top = toPages(reranked.get(rerankKey("G", q, scope)) ?? []).slice(0, 10);
  else top = wordSearch(method, q, scope, 10);
  const right = new Set(q.groups.flat());
  const rank = top.findIndex((t) => right.has(t.ref)) + 1;
  const top5 = new Set(top.slice(0, 5).map((t) => t.ref));
  const groupsFound = q.groups.filter((g) => g.some((r) => top5.has(r))).length;
  // What the app would really send Claude: up to SEARCH_PAGES pages, each at least SEARCH_SHARE of the best score.
  // The share rule is for word-search scores; the other methods' scores aren't on that scale, so they send the top 4.
  const best = top[0]?.score ?? 0;
  const wordOnly = method === "A" || method === "B0" || method === "B";
  const sentRefs = top
    .slice(0, SEARCH_PAGES)
    .filter((t) => !wordOnly || t.score >= best * SEARCH_SHARE)
    .map((t) => t.ref);
  return { q, top, rank, groupsFound, sent: sentRefs.some((r) => right.has(r)) };
}

interface Tally { n: number; top1: number; top3: number; top5: number; rr: number; sent: number; groups: number; groupsFound: number }
const blank = (): Tally => ({ n: 0, top1: 0, top3: 0, top5: 0, rr: 0, sent: 0, groups: 0, groupsFound: 0 });
function add(t: Tally, r: Result): void {
  t.n++;
  if (r.rank === 1) t.top1++;
  if (r.rank && r.rank <= 3) t.top3++;
  if (r.rank && r.rank <= 5) t.top5++;
  if (r.rank) t.rr += 1 / r.rank;
  if (r.sent) t.sent++;
  t.groups += r.q.groups.length;
  t.groupsFound += r.groupsFound;
}
const row = (label: string, t: Tally): string =>
  `| ${label} | ${t.n} | ${t.top1} | ${t.top3} | ${t.top5} | ${(t.rr / t.n).toFixed(2)} | ${t.sent} | ${t.groups ? `${t.groupsFound}/${t.groups}` : "-"} |`;
const HEAD = ["| | Questions | First | Top 3 | Top 5 | MRR | Sent to Claude | Places found (top 5) |", "| --- | --- | --- | --- | --- | --- | --- | --- |"];

const shortRef = (ref: string): string => {
  const { book, pdfPage } = parseRef(ref);
  return `${book[0]}${pdfPage}${practice.has(ref) ? "(quiz)" : ""}`;
};

// ---------- Reranking (E: D's top 20 pages; G: F's top 20 pieces), saved once ----------

const RERANK_POOL = 20;
const rerankModel = args.find((a, i) => args[i - 1] === "--reranker") ?? "rerank-2.5-lite";
const RERANK_FILE = `${RETRIEVAL_DIR}/rerank-v1.json`;
type SavedRerank = Record<string, Ranked>;
const savedRerank: SavedRerank = existsSync(RERANK_FILE) ? (JSON.parse(readFileSync(RERANK_FILE, "utf8")) as SavedRerank) : {};
const rerankPool = (m: "E" | "G", q: Question, scope: string): string[] =>
  (m === "E" ? fused("pages", q, scope, 30) : fused("pieces", q, scope, PIECE_FETCH)).slice(0, RERANK_POOL).map((t) => t.ref);
/** The key holds the reranker, the scope and the candidates, so a change to the search or the model asks again. */
const rerankKey = (m: "E" | "G", q: Question, scope: string): string =>
  `${rerankModel}|${m === "G" ? "pieces|" : ""}${scope}|${q.id}|${rerankPool(m, q, scope).join(",")}`;
const rerankText = (m: "E" | "G", ref: string): string => {
  if (m === "G") return searchText(pieceById.get(ref)!);
  const { book, pdfPage } = parseRef(ref);
  return readPage(book, pdfPage);
};
const reranked = new Map<string, Ranked>();
let rerankTokens = 0;
for (const m of ["E", "G"] as const) {
  if (!methods.includes(m)) continue;
  const jobs = set.questions.flatMap((q) => (q.groups.length ? [[q, q.book], [q, "both"]] : [[q, "both"]]) as [Question, string][]);
  const todo = jobs.filter(([q, s]) => !savedRerank[rerankKey(m, q, s)]);
  if (todo.length && !paid) {
    dropMethods([m], `${todo.length} searches have no saved ${rerankModel} order. Run again with --yes (a few cents at most).`);
    continue;
  }
  const reranker = todo.length ? new VoyageReranker(rerankModel) : null;
  let tokens = 0;
  for (const [q, s] of todo) {
    const pool = rerankPool(m, q, s);
    const r = await reranker!.rerank(q.q, pool.map((ref) => rerankText(m, ref)));
    savedRerank[rerankKey(m, q, s)] = r.order.map((o) => ({ ref: pool[o.index]!, score: o.score }));
    tokens += r.tokens;
  }
  if (todo.length) {
    writeFileSync(RERANK_FILE, JSON.stringify(savedRerank));
    console.log(`${m}: reranked ${todo.length} searches with ${rerankModel}: ${tokens.toLocaleString()} tokens`);
  }
  rerankTokens += tokens;
  for (const [q, s] of jobs) reranked.set(rerankKey(m, q, s), savedRerank[rerankKey(m, q, s)]!);
}

const date = new Date().toISOString().slice(0, 10);
const out: string[] = [
  `# Retrieval run, ${date}`,
  "",
  `Test set ${set.version}: ${set.questions.length} questions. Methods: ${methods.join(", ")}. Haiku spend this run: $${spent.toFixed(4)}.`,
  `"Sent to Claude" uses the app's own rule: up to ${SEARCH_PAGES} pages, each scoring at least ${SEARCH_SHARE * 100}% of the best.`,
  "Right pages are in **bold**; a = anatomy, b = biology.",
  "",
];
const answerable = set.questions.filter((q) => q.groups.length);
const notInBook = set.questions.filter((q) => !q.groups.length);
const summary: string[] = [];

for (const method of methods) {
  const own = answerable.map((q) => run(method, q, q.book));
  const both = answerable.map((q) => run(method, q, "both"));
  const byKind = new Map<string, Tally>();
  const total = blank();
  for (const r of own) {
    add(total, r);
    const k = byKind.get(r.q.kind) ?? blank();
    add(k, r);
    byKind.set(r.q.kind, k);
  }
  const totalBoth = blank();
  for (const r of both) add(totalBoth, r);

  out.push(`## Method ${method}`, "", ...HEAD);
  for (const [kind, t] of byKind) out.push(row(kind, t));
  out.push(row("**All, own book**", total), row("All, both books searched", totalBoth), "");

  // Not in the book: the best score should be low. Compare with the answerable questions' best scores.
  const tops = own.map((r) => r.top[0]?.score ?? 0).sort((a, b) => a - b);
  const none = notInBook.map((q) => ({ q, r: run(method, q, "both") }));
  out.push(
    "**Not in the book:** best scores " + none.map(({ q, r }) => `${q.id} ${(r.top[0]?.score ?? 0).toFixed(method === "C" || method === "E" || method === "G" ? 3 : method === "D" || method === "F" ? 4 : 1)}`).join(", ") +
      `. Answerable questions' best scores: lowest ${tops[0]?.toFixed(method === "C" ? 3 : 1)}, median ${tops[Math.floor(tops.length / 2)]?.toFixed(method === "C" ? 3 : 1)}.`,
    "",
    "| Question | Kind | First right at | Top 5 |",
    "| --- | --- | --- | --- |",
  );
  for (const r of own) {
    const right = new Set(r.q.groups.flat());
    const shown = r.top.slice(0, 5).map((t) => (right.has(t.ref) ? `**${shortRef(t.ref)}**` : shortRef(t.ref))).join(", ");
    out.push(`| ${r.q.id} ${r.q.q.replace(/\|/g, "/")} | ${r.q.kind} | ${r.rank || "missed"} | ${shown || "nothing"} |`);
  }
  out.push("");
  summary.push(
    `${method}: first ${total.top1}/${total.n}, top 3 ${total.top3}, top 5 ${total.top5}, MRR ${(total.rr / total.n).toFixed(2)}, sent ${total.sent}, places ${total.groupsFound}/${total.groups}` +
      ` | both books: top 3 ${totalBoth.top3}, sent ${totalBoth.sent}`,
  );
}

mkdirSync(`${RETRIEVAL_DIR}/results`, { recursive: true });
const file = `${RETRIEVAL_DIR}/results/${date}-${methods.join("-")}.md`;
writeFileSync(file, out.join("\n") + "\n");
console.log(summary.join("\n"));
console.log(`report: ${file}`);
