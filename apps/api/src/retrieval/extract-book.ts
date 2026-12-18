import { mkdirSync, writeFileSync } from "node:fs";
import { findPdftotext, readPdf, findPageOffset, printedPage, isPracticePage } from "../material.ts";
import { bookDir, pageFile } from "./common.ts";

/**
 * Reads a whole PDF the same way the app does, and saves one text file per page plus pages.json
 * (printed page numbers and practice-page marks). Free, no AI.
 *   npx tsx src/retrieval/extract-book.ts <pdf> <book id>
 */
const [pdf, book] = process.argv.slice(2);
if (!pdf || !book) throw new Error("usage: extract-book.ts <pdf> <book id>");
const pages = await readPdf(findPdftotext(), pdf);
const { offset, agreeing } = findPageOffset(pages);
mkdirSync(`${bookDir(book)}/pages`, { recursive: true });
const summary = pages.map((p) => {
  writeFileSync(pageFile(book, p.pdfPage), p.text);
  return { pdfPage: p.pdfPage, printed: printedPage(p.pdfPage, offset), practice: isPracticePage(p.text), chars: p.text.length };
});
writeFileSync(`${bookDir(book)}/pages.json`, JSON.stringify({ book, pdf, offset, agreeing, pages: summary }, null, 1));
console.log(`${book}: ${pages.length} pages, printed = pdf + ${offset} (${agreeing} agree), practice pages ${summary.filter((s) => s.practice).length}`);
