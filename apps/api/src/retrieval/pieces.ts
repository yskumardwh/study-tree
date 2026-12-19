import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { bookDir, readBookPages, readPage, type PageInfo } from "./common.ts";

/**
 * Smarter chunks (RAG learning, Step 3): each teaching page is cut into pieces, so search can score one paragraph
 * instead of a whole page that blurs three ideas together. Claude still gets the whole page (parent-child), so page
 * references keep working.
 *
 * - Paragraphs: pdftotext puts each paragraph on one line. Whole paragraphs are packed into a piece up to PIECE_CHARS;
 *   only a paragraph longer than that is split, at sentence ends, with about OVERLAP characters carried over.
 * - A piece never crosses a page, so it always belongs to one page.
 * - Headings: the section comes from the running header ("19.3 • Cardiac Cycle", see section-map.ts); the subheading
 *   is the last short line without an ending full stop ("Phases of the Cardiac Cycle"). Both go in front of the
 *   piece's search text, so a paragraph that never names its topic still carries it.
 */
export const PIECE_CHARS = 600;
const OVERLAP = 100;
const RUNNING_HEAD = /^(\d{1,2}\.\d{1,2})\s*[•|]\s*(.+)$/;
const NUMBER_ONLY = /^\s*\d{1,4}\s*$/;

export interface Piece {
  /** "anatomy:823#2": the page and the piece's place on it. */
  id: string;
  page: string;
  heading: string;
  /** The book's own words. */
  text: string;
}

/** What search and embeddings read: the heading, then the book's words. */
export const searchText = (p: Piece): string => (p.heading ? `${p.heading}\n${p.text}` : p.text);

const isSubheading = (line: string): boolean =>
  line.length >= 3 && line.length <= 70 && /^[A-Z]/.test(line) && !/[.:;,?!]$/.test(line) && !/^(FIGURE|TABLE)\b/.test(line);

/** Splits a long paragraph at sentence ends into parts up to `max` characters, each starting with ~OVERLAP of the last. */
function splitLong(para: string, max: number): string[] {
  const sentences = para.match(/[^.!?]+[.!?]+["”’)]*\s*|[^.!?]+$/g) ?? [para];
  const parts: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > max) {
      parts.push(cur.trim());
      const tail = cur.slice(-OVERLAP);
      cur = tail.slice(tail.indexOf(" ") + 1);
    }
    cur += s;
    while (cur.length > max * 1.5) {
      // A "sentence" with no full stop (a list or a table run together): cut at a space.
      const cut = cur.lastIndexOf(" ", max) > 0 ? cur.lastIndexOf(" ", max) : max;
      parts.push(cur.slice(0, cut).trim());
      cur = cur.slice(Math.max(0, cut - OVERLAP));
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function piecesOfPage(book: string, info: PageInfo, text: string, carried: string | null): { pieces: Piece[]; sub: string | null } {
  const ref = `${book}:${info.pdfPage}`;
  const section = info.section ?? "";
  let sub = carried;
  const pieces: Piece[] = [];
  let buf = "";
  let bufSub = sub;
  const flush = (): void => {
    if (!buf.trim()) return;
    const heading = [section, bufSub].filter(Boolean).join(" › ");
    pieces.push({ id: `${ref}#${pieces.length + 1}`, page: ref, heading, text: buf.trim() });
    buf = "";
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || NUMBER_ONLY.test(line) || RUNNING_HEAD.test(line)) continue;
    if (isSubheading(line)) {
      flush();
      sub = line;
      bufSub = sub;
      continue;
    }
    if (line.length > PIECE_CHARS) {
      flush();
      bufSub = sub;
      for (const part of splitLong(line, PIECE_CHARS)) {
        buf = part;
        flush();
      }
      continue;
    }
    if (buf && buf.length + line.length + 1 > PIECE_CHARS) flush();
    if (!buf) bufSub = sub;
    buf += (buf ? "\n" : "") + line;
  }
  flush();
  return { pieces, sub };
}

/** Every teaching page's pieces, cut once and saved in the book's folder. */
export function bookPieces(book: string): Piece[] {
  const file = `${bookDir(book)}/pieces.json`;
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { pieceChars: number; pieces: Piece[] };
    if (saved.pieceChars === PIECE_CHARS) return saved.pieces;
  }
  const sections = JSON.parse(readFileSync(`${bookDir(book)}/sections.json`, "utf8")) as { pages: PageInfo[] };
  const sectionOf = new Map(sections.pages.map((p) => [p.pdfPage, p.section ?? null]));
  const all: Piece[] = [];
  let sub: string | null = null;
  let lastSection: string | null = null;
  for (const p of readBookPages(book).pages) {
    if (p.practice) continue;
    const text = readPage(book, p.pdfPage);
    if (!text.trim()) continue;
    const section = sectionOf.get(p.pdfPage) ?? null;
    if (section !== lastSection) sub = null;
    lastSection = section;
    const r = piecesOfPage(book, { ...p, section }, text, sub);
    sub = r.sub;
    all.push(...r.pieces);
  }
  writeFileSync(file, JSON.stringify({ pieceChars: PIECE_CHARS, pieces: all }));
  return all;
}

// Run directly: cut both books and print a summary plus one sample page.
if (process.argv[1]?.endsWith("pieces.ts")) {
  for (const book of ["anatomy", "biology"]) {
    const ps = bookPieces(book);
    const lens = ps.map((p) => p.text.length).sort((a, b) => a - b);
    const pages = new Set(ps.map((p) => p.page)).size;
    const noHead = ps.filter((p) => !p.heading).length;
    console.log(
      `${book}: ${ps.length} pieces on ${pages} pages; length median ${lens[lens.length >> 1]}, longest ${lens[lens.length - 1]}; ${noHead} with no heading`,
    );
  }
  const sample = process.argv[2] ?? "anatomy:823";
  const [b] = sample.split(":");
  for (const p of bookPieces(b!).filter((x) => x.page === sample)) console.log(`\n[${p.id}] ${p.heading}\n${p.text.slice(0, 160)}…`);
}
