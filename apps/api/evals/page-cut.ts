import { readFileSync } from "node:fs";
import { PAGE_CHARS, SEARCH_PAGES } from "../src/book.ts";
import { EXTRA_WEIGHT, PageIndex } from "../src/search.ts";
import { RERANK_POOL, SMART_FETCH } from "../src/smart-search.ts";
import { EVAL_DIR, NotCached, openBench } from "../src/retrieval/bench.ts";
import { RETRIEVAL_DIR, readBookPages, readPage, type Question } from "../src/retrieval/common.ts";
import { fuse, topK } from "../src/retrieval/vectors.ts";
import { loadVectors } from "../src/retrieval/vector-store.ts";
import { readGraphQuestions } from "./graphrag.ts";

/**
 * R5 follow-up (20 Dec 2026): the graph sent a third fewer pages and was still mostly right. Can today's search (E)
 * do the same by itself? E always sends its top 4; here it keeps only pages whose rerank score is at least a share
 * of the best page's score. Free: every embedding and rerank comes from the saved caches (nothing is bought).
 */

type Item = { id: string; set: string; groups: string[][]; order: { ref: string; score: number }[] };

const pagesOf = (book: string) => readBookPages(book).pages.filter((p) => !p.practice).map((p) => ({ materialId: book, pdfPage: p.pdfPage, text: readPage(book, p.pdfPage) }));

async function main() {
  const bench = openBench({ paid: false });
  const { embedder, reranker } = bench.lab;
  const items: Item[] = [];

  async function rank(set: string, q: Question, index: PageIndex, vectors: { item: string; vector: Float32Array }[], terms: string[]) {
    const v = (await embedder.embed([q.q], "query")).vectors[0]!;
    const meaning = topK(v, vectors, SMART_FETCH);
    const words = index.search(q.q, terms.join(", "), 30, EXTRA_WEIGHT).slice(0, SMART_FETCH).map((h) => `${h.page.materialId}:${h.page.pdfPage}`);
    const pool = fuse([words, meaning.map((m) => m.item)]).map((f) => f.key).slice(0, RERANK_POOL);
    const textOf = (ref: string) => readPage(ref.split(":")[0]!, Number(ref.split(":")[1]));
    const r = await reranker.rerank(q.q, pool.map((ref) => textOf(ref).slice(0, PAGE_CHARS)));
    items.push({ id: q.id, set, groups: q.groups, order: r.order.map((o) => ({ ref: pool[o.index]!, score: o.score })) });
  }

  // The bench's questions (anatomy, biology, both), as in R1–R4.
  const terms = JSON.parse(readFileSync(`${RETRIEVAL_DIR}/terms-v1.json`, "utf8")) as Record<string, { terms: string[] }>;
  const teaching: Record<string, ReturnType<typeof pagesOf>> = { anatomy: pagesOf("anatomy"), biology: pagesOf("biology") };
  teaching.both = [...teaching.anatomy!, ...teaching.biology!];
  const indexes: Record<string, PageIndex> = {};
  let skipped = 0;
  for (const q of bench.questions) {
    indexes[q.book] ??= new PageIndex(teaching[q.book]!);
    try {
      await rank("bench", q, indexes[q.book]!, bench.lab.vectors[q.book]!, terms[q.id]?.terms ?? []);
    } catch (e) {
      if (e instanceof NotCached) skipped++;
      else throw e;
    }
  }
  // R5's 18 linking questions on the CS book.
  const csTerms = JSON.parse(readFileSync(`${EVAL_DIR}/graph-terms-v1.json`, "utf8")) as Record<string, string[]>;
  const cs = loadVectors("cs", "voyage-4", 1024);
  const csIndex = new PageIndex(pagesOf("cs"));
  for (const q of readGraphQuestions()) await rank("cs", q, csIndex, cs.refs.map((r, i) => ({ item: r, vector: cs.vectors[i]! })), csTerms[q.id] ?? []);
  console.log(`${items.length} questions from the caches (${skipped} bench questions not cached, left out).`);

  const keep = (o: Item["order"], share: number, min: number) => {
    const top = o[0]?.score ?? 0;
    return o.slice(0, SEARCH_PAGES).filter((x, i) => i < min || x.score >= share * top).map((x) => x.ref);
  };
  for (const set of ["bench", "cs"]) {
    const ratios = items.filter((i) => i.set === set && i.order[0]).map((i) => i.order.slice(1, 4).map((x) => x.score / i.order[0]!.score));
    for (const k of [0, 1, 2]) {
      const xs = ratios.map((r) => r[k]!).filter((x) => x !== undefined).sort((a, b) => a - b);
      console.log(`${set}: page ${k + 2} score as a share of the best: lowest ${xs[0]?.toFixed(2)}, middle ${xs[Math.floor(xs.length / 2)]?.toFixed(2)}, highest ${xs.at(-1)?.toFixed(2)}`);
    }
    const its = items.filter((i) => i.set === set);
    const covered = its.filter((i) => i.groups.length > 0);
    const multi = covered.filter((i) => i.groups.length > 1);
    const off = its.filter((i) => i.groups.length === 0);
    console.log(`\n${set}: ${covered.length} questions the book covers (${multi.length} with two or more parts), ${off.length} it doesn't`);
    const rows: Record<string, Record<string, string | number>> = {};
    for (const [label, share, min] of [["E today (top 4)", 0, 4], ["keep ≥ 50% of best", 0.5, 1], ["keep ≥ 50%, at least 2", 0.5, 2], ["keep ≥ 70% of best", 0.7, 1], ["keep ≥ 80% of best", 0.8, 1], ["keep ≥ 85% of best", 0.85, 1], ["keep ≥ 90% of best", 0.9, 1], ["keep ≥ 90%, at least 2", 0.9, 2]] as const) {
      const sent = (i: Item) => keep(i.order, share, min);
      rows[label] = {
        "right page sent": covered.filter((i) => sent(i).some((r) => i.groups.flat().includes(r))).length,
        "every part sent": multi.filter((i) => i.groups.every((g) => g.some((r) => sent(i).includes(r)))).length,
        "pages (covered)": covered.reduce((n, i) => n + sent(i).length, 0),
        "pages (not in book)": off.reduce((n, i) => n + sent(i).length, 0),
      };
    }
    console.table(rows);
  }
}

await main();
