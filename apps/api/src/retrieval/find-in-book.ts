import { readBookPages, readPage } from "./common.ts";

/**
 * Shows where a phrase is taught inside a page range of an extracted book, to label the answer key. The range comes
 * from the book's sections (toc.txt), so this narrows down pages within a section; it never picks the section.
 *   npx tsx src/retrieval/find-in-book.ts <book id> <from pdf page> <to pdf page> <regex> [context chars]
 */
const [book, from, to, pattern, ctx = "160"] = process.argv.slice(2);
if (!book || !from || !to || !pattern) throw new Error("usage: find-in-book.ts <book id> <from> <to> <regex> [context]");
const re = new RegExp(pattern, "gi");
const around = Number(ctx);
for (const p of readBookPages(book).pages) {
  if (p.pdfPage < Number(from) || p.pdfPage > Number(to)) continue;
  const text = readPage(book, p.pdfPage).replace(/\s+/g, " ");
  const hits = [...text.matchAll(re)];
  const m = hits[0];
  if (!m) continue;
  const start = Math.max(0, m.index - around);
  console.log(
    `pdf ${p.pdfPage} (printed ${p.printed})${p.practice ? " PRACTICE" : ""} hits=${hits.length}: …${text.slice(start, m.index + m[0].length + around)}…`,
  );
}
