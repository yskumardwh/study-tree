import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Shared paths and types for the retrieval test set (RAG learning, Step 0, 18 Dec 2026).
 * The books, their page texts and the check sheet live in data/retrieval-set/, which git ignores: the PDFs are large
 * and the page texts are the books' own words. Only the questions and page numbers (set-v1.json) are committed.
 */

/** data/retrieval-set at the repo root, or RETRIEVAL_DIR if set. */
export const RETRIEVAL_DIR = process.env.RETRIEVAL_DIR ?? fileURLToPath(new URL("../../../../data/retrieval-set", import.meta.url));

/** The committed test set. */
export const SET_FILE = fileURLToPath(new URL("./set-v1.json", import.meta.url));

export const bookDir = (book: string): string => `${RETRIEVAL_DIR}/books/${book}`;
export const pageFile = (book: string, pdfPage: number): string => `${bookDir(book)}/pages/p${String(pdfPage).padStart(4, "0")}.txt`;
export const readPage = (book: string, pdfPage: number): string => readFileSync(pageFile(book, pdfPage), "utf8");

export interface PageInfo {
  pdfPage: number;
  printed: number | null;
  practice: boolean;
  chars: number;
  section?: string | null;
}

export interface BookPages {
  book: string;
  pdf: string;
  offset: number | null;
  agreeing: number;
  pages: PageInfo[];
}

export const readBookPages = (book: string): BookPages => JSON.parse(readFileSync(`${bookDir(book)}/pages.json`, "utf8")) as BookPages;

export interface Question {
  id: string;
  book: string;
  kind: string;
  q: string;
  meaning?: string;
  /** Each inner list is one place the answer is taught, as "book:pdfPage"; any page in it counts. */
  groups: string[][];
  note?: string;
}

export interface TestSet {
  version: string;
  books: Record<string, { title: string; pages: number; printed: string; licence: string }>;
  questions: Question[];
}

export const readSet = (): TestSet => JSON.parse(readFileSync(SET_FILE, "utf8")) as TestSet;

/** "anatomy:823" to its book and page. */
export function parseRef(ref: string): { book: string; pdfPage: number } {
  const [book = "", page = ""] = ref.split(":");
  return { book, pdfPage: Number(page) };
}
