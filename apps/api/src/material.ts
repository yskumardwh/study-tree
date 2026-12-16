import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Phase 1a slice 1 (16 Dec): reading a book's pages. No AI, nothing billed.
 * pdftotext comes with Git for Windows on the laptop (Xpdf) and with Poppler on Linux servers.
 * Both write the text of each page followed by a form feed, which is how pages are told apart.
 */

export interface ReadPage {
  /** Page number in the PDF file, from 1. */
  pdfPage: number;
  text: string;
}

/** Where pdftotext is: PDFTOTEXT if set, then the copy Git for Windows installs, then the PATH. */
export function findPdftotext(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.PDFTOTEXT?.trim();
  if (set) return set;
  if (process.platform === "win32") {
    for (const p of [
      "C:\\Program Files\\Git\\mingw64\\bin\\pdftotext.exe",
      "C:\\Program Files (x86)\\Git\\mingw64\\bin\\pdftotext.exe",
    ]) {
      if (existsSync(p)) return p;
    }
  }
  return "pdftotext";
}

/** Splits pdftotext output into pages. `first` is the PDF page number of the first page in the text. */
export function splitPages(output: string, first = 1): ReadPage[] {
  const parts = output.replace(/\r\n?/g, "\n").split("\f");
  // The text ends with a form feed, so the last part is empty: drop it, but keep empty pages in the middle.
  if (parts.length > 0 && parts[parts.length - 1]!.trim() === "") parts.pop();
  return parts.map((text, i) => ({ pdfPage: first + i, text: text.trim() }));
}

/** Reads pages `from` to `to` (both optional: the whole book) of a PDF on disk. */
export function readPdf(pdftotext: string, file: string, from?: number, to?: number): Promise<ReadPage[]> {
  const args = ["-enc", "UTF-8"];
  if (from) args.push("-f", String(from));
  if (to) args.push("-l", String(to));
  args.push(file, "-");
  return new Promise((resolve, reject) => {
    const child = spawn(pdftotext, args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => (err += b.toString()));
    child.on("error", (e) => reject(new Error(`pdftotext could not start (${e.message}). Set PDFTOTEXT to its path.`)));
    child.on("close", (code) => {
      const text = Buffer.concat(out).toString("utf8");
      // pdftotext reports some damaged PDFs with an error but still reads most pages; keep what it read.
      if (code !== 0 && text.trim() === "") return reject(new Error(err.trim() || `pdftotext stopped (code ${code}).`));
      resolve(splitPages(text, from ?? 1));
    });
  });
}

const firstLast = (text: string): string[] => {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return [...lines.slice(0, 2), ...lines.slice(-2)];
};

/** Numbers that could be the printed page number: alone on a line, or at the start or end of a header or footer line. */
export function pageNumberCandidates(text: string): number[] {
  const found = new Set<number>();
  for (const line of firstLast(text)) {
    const start = /^(\d{1,4})(?=\s|$)/.exec(line);
    const end = /(?:^|\s)(\d{1,4})$/.exec(line);
    for (const m of [start, end]) if (m) found.add(Number(m[1]));
  }
  return [...found].filter((n) => n > 0);
}

export interface PageNumbers {
  /** printed page = PDF page + offset, or null when no steady numbering was found. */
  offset: number | null;
  /** How many pages agreed, out of the pages that had text. */
  agreeing: number;
}

/**
 * Finds the gap between PDF page numbers and the book's printed numbers by voting: each page votes for
 * (candidate - PDF page). Real page numbers all give the same gap; chapter numbers and list numbers don't.
 */
export function findPageOffset(pages: ReadPage[]): PageNumbers {
  const votes = new Map<number, number>();
  let withText = 0;
  for (const p of pages) {
    if (!p.text) continue;
    withText += 1;
    for (const offset of new Set(pageNumberCandidates(p.text).map((n) => n - p.pdfPage))) {
      votes.set(offset, (votes.get(offset) ?? 0) + 1);
    }
  }
  let best: [number, number] | null = null;
  for (const [offset, count] of votes) {
    if (!best || count > best[1] || (count === best[1] && Math.abs(offset) < Math.abs(best[0]))) best = [offset, count];
  }
  if (!best) return { offset: null, agreeing: 0 };
  const enough = Math.max(2, Math.ceil(withText * 0.4));
  return best[1] >= enough ? { offset: best[0], agreeing: best[1] } : { offset: null, agreeing: best[1] };
}

/** The printed page number to show, or null before the book's page 1 (front matter) or when unknown. */
export function printedPage(pdfPage: number, offset: number | null): number | null {
  if (offset === null) return null;
  const n = pdfPage + offset;
  return n >= 1 ? n : null;
}

/**
 * Practice pages (review questions, key terms, exercises) are kept but skipped by search: the 16 Dec word search
 * test found they crowd out the teaching pages. Told apart by a heading near the top of the page.
 */
const PRACTICE_HEAD =
  /(^|•|\s)(Key Terms|Review Questions|Critical Thinking Questions|Chapter Review|Interactive Link Questions|Exercises|Multiple Choice Questions|Self[- ]Assessment|Practice Questions|Problems)\b/i;

export function isPracticePage(text: string): boolean {
  const top = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4);
  return top.some((l) => PRACTICE_HEAD.test(l) && l.length < 120);
}

/** A PDF whose pages have almost no text is a scan (photos of pages). Scans come in phase 2. */
export function looksScanned(pages: ReadPage[]): boolean {
  if (pages.length === 0) return true;
  const chars = pages.reduce((n, p) => n + p.text.replace(/\s/g, "").length, 0);
  return chars / pages.length < 20;
}
