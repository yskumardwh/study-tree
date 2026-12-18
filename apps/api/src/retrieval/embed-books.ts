import { readBookPages, readPage } from "./common.ts";
import { FakeEmbedder, VoyageEmbedder, type Embedder } from "./vectors.ts";
import { loadVectors, saveVectors } from "./vector-store.ts";

/**
 * Embeds every teaching page of the test books once (RAG learning, Step 1). Practice pages are skipped, as search
 * skips them. Pages that already have a vector for this model are skipped too, so a rerun never pays twice, and
 * progress is saved after every batch, so a stopped run picks up where it left off.
 *   tsx --env-file-if-exists=../../.env src/retrieval/embed-books.ts            estimate only, free
 *   tsx --env-file-if-exists=../../.env src/retrieval/embed-books.ts --yes      embed with voyage-4 (billed)
 *   tsx src/retrieval/embed-books.ts --fake                                      fake vectors, to test the plumbing
 */
const args = process.argv.slice(2);
const fake = args.includes("--fake");
const paid = args.includes("--yes");
const BOOKS = ["anatomy", "biology"];
/** Teaching pages with any text. Blank pages (the covers) are skipped: Voyage refuses empty input, and they hold nothing to find. */
const teaching = (book: string) => readBookPages(book).pages.filter((p) => !p.practice && readPage(book, p.pdfPage).trim() !== "");
/** Pages per request: about 60,000 tokens, well inside Voyage's limits. */
const BATCH = 48;
/** voyage-4: $0.06 per million tokens after the free 200 million (MongoDB docs, checked 18 Dec 2026). */
const PRICE_PER_M = 0.06;

let embedder: Embedder | null = null;
const getEmbedder = (): Embedder => (embedder ??= fake ? new FakeEmbedder() : new VoyageEmbedder());
const model = fake ? "fake" : "voyage-4";
const dims = fake ? 256 : 1024;

let tokens = 0;
for (const book of BOOKS) {
  const pages = teaching(book);
  const store = loadVectors(book, model, dims);
  const have = new Set(store.refs);
  const todo = pages.filter((p) => !have.has(`${book}:${p.pdfPage}`));
  const chars = todo.reduce((n, p) => n + p.chars, 0);
  console.log(`${book}: ${pages.length} teaching pages, ${store.refs.length} embedded, ${todo.length} to do (about ${Math.round(chars / 4).toLocaleString()} tokens)`);
  if (!todo.length) continue;
  if (!fake && !paid) {
    const est = chars / 4;
    console.log(`  estimate: about $${((est / 1e6) * PRICE_PER_M).toFixed(3)} at list price, or free inside the 200 million free tokens. Run with --yes to embed.`);
    continue;
  }
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const r = await getEmbedder().embed(batch.map((p) => readPage(book, p.pdfPage)), "document");
    batch.forEach((p, j) => {
      store.refs.push(`${book}:${p.pdfPage}`);
      store.vectors.push(r.vectors[j]!);
    });
    tokens += r.tokens;
    saveVectors(book, store);
    process.stdout.write(`  ${Math.min(i + BATCH, todo.length)}/${todo.length}\r`);
  }
  console.log("");
}

// Count check: every teaching page has exactly one vector, and nothing else does.
let ok = true;
for (const book of BOOKS) {
  const want = new Set(teaching(book).map((p) => `${book}:${p.pdfPage}`));
  const { refs } = loadVectors(book, model, dims);
  const dupes = refs.length - new Set(refs).size;
  const extra = refs.filter((r) => !want.has(r)).length;
  const missing = [...want].filter((r) => !refs.includes(r)).length;
  if (refs.length && (dupes || extra || missing)) ok = false;
  console.log(`check ${book}/${model}: ${refs.length} vectors, ${missing} missing, ${dupes} twice, ${extra} not teaching pages`);
}
if (tokens) console.log(`tokens used: ${tokens.toLocaleString()} (list price $${((tokens / 1e6) * PRICE_PER_M).toFixed(4)})`);
if (!ok) process.exitCode = 1;
