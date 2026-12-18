import { writeFileSync } from "node:fs";
import { bookDir, readBookPages, readPage, type PageInfo } from "./common.ts";

/**
 * Which section each page of an extracted OpenStax book belongs to, from its running header ("19.3 • Cardiac Cycle").
 * Writes sections.json and toc.txt. Used to label the answer key from the book's own structure, not from search.
 *   npx tsx src/retrieval/section-map.ts <book id>
 */
const book = process.argv[2];
if (!book) throw new Error("usage: section-map.ts <book id>");
const HEAD = /^(\d{1,2}\.\d{1,2})\s*[•|]\s*(.+)$/;
let current: string | null = null;
const pages: PageInfo[] = [];
for (const p of readBookPages(book).pages) {
  const lines = readPage(book, p.pdfPage).split("\n").map((l) => l.trim()).filter(Boolean);
  const hit = lines.slice(0, 3).map((l) => HEAD.exec(l)).find(Boolean);
  if (hit) current = `${hit[1]} ${hit[2]}`;
  pages.push({ ...p, section: current });
}
const toc: { section: string | null; from: number; to: number }[] = [];
for (const p of pages) {
  const last = toc[toc.length - 1];
  if (last && last.section === p.section) last.to = p.pdfPage;
  else toc.push({ section: p.section ?? null, from: p.pdfPage, to: p.pdfPage });
}
writeFileSync(`${bookDir(book)}/sections.json`, JSON.stringify({ pages, toc }, null, 1));
const lines = toc.map((t) => `${String(t.from).padStart(4)}-${String(t.to).padEnd(4)} ${t.section}`);
writeFileSync(`${bookDir(book)}/toc.txt`, lines.join("\n") + "\n");
console.log(`${book}: ${toc.length} sections`);
