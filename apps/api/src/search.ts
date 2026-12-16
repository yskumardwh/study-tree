/**
 * Phase 1a slice 3 (16 Dec): word search over a subject's pages. No AI, no new library.
 *
 * Pages are ranked with BM25, the usual ranked word search: a word counts more when it is rare across the books and
 * when it appears often on the page, and long pages don't win just by being long. The research check
 * (C:\dev\research\medicine-test, 16 Dec) found the right teaching page in the top 5 for most textbook-term questions.
 *
 * Haiku's rewrite (textbook terms for the question) is searched too, but the student's own words count more.
 */

const STOP = new Set(
  (
    "a an the of in on at to for and or is are was were be been by with as it its this that these those from how why what when where which who whom " +
    "does do did can could would should will shall may might must my me i you your into out about not no than then there their they he she we our us " +
    "explain describe define write short note notes give tell please mean means meaning"
  ).split(" "),
);

/** A rough English stem, so "contracts", "contracted" and "contracting" meet. Deliberately simple. */
export function stem(w: string): string {
  return w.replace(/(ing|ed|es|s)$/, "").replace(/(.)\1$/, "$1");
}

/** The searchable words of a text: lower case, accents off, no stop words, stemmed. Two letters is enough ("Rh", "pH"). */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

/** Page text without lines that are only a page number. */
export function cleanPage(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^\s*\d{1,4}\s*$/.test(l))
    .join("\n");
}

export interface IndexedPage {
  materialId: string;
  pdfPage: number;
  text: string;
  len: number;
  tf: Map<string, number>;
}

export class PageIndex {
  readonly pages: IndexedPage[];
  private readonly df = new Map<string, number>();
  private readonly avg: number;

  constructor(pages: { materialId: string; pdfPage: number; text: string }[]) {
    this.pages = pages.map((p) => {
      const text = cleanPage(p.text);
      const toks = words(text);
      const tf = new Map<string, number>();
      for (const w of toks) tf.set(w, (tf.get(w) ?? 0) + 1);
      return { materialId: p.materialId, pdfPage: p.pdfPage, text, len: toks.length, tf };
    });
    for (const p of this.pages) for (const w of p.tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
    this.avg = this.pages.reduce((n, p) => n + p.len, 0) / Math.max(1, this.pages.length) || 1;
  }

  /**
   * The best pages for the student's words, helped by extra terms (Haiku's rewrite) at a lower weight.
   * A word in both counts once, at the student's weight.
   */
  search(query: string, extra = "", limit = 5, extraWeight = EXTRA_WEIGHT): { page: IndexedPage; score: number }[] {
    const weights = new Map<string, number>();
    for (const w of words(extra)) weights.set(w, extraWeight);
    for (const w of words(query)) weights.set(w, 1);
    const n = this.pages.length;
    const hits: { page: IndexedPage; score: number }[] = [];
    for (const page of this.pages) {
      let score = 0;
      for (const [w, weight] of weights) {
        const f = page.tf.get(w);
        if (!f) continue;
        const df = this.df.get(w)!;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (weight * idf * (f * (K1 + 1))) / (f + K1 * (1 - B + (B * page.len) / this.avg));
      }
      if (score > 0) hits.push({ page, score });
    }
    return hits.sort((a, b) => b.score - a.score || a.page.pdfPage - b.page.pdfPage).slice(0, limit);
  }
}

const K1 = 1.2;
const B = 0.75;
/** Words shown before the first match in a snippet, in characters. */
const LEAD = 40;
/**
 * How much each of Haiku's terms counts next to one of the student's own words. Chosen on the 16 Dec research pages
 * (161 real textbook pages, 21 questions, Haiku's saved terms): 0.4 put the right page first for 6 of 7 textbook-term
 * and 8 of 9 everyday questions, and in the top 3 for all of them. Capping the terms' total, or boosting the student's
 * rare words, did no better.
 */
export const EXTRA_WEIGHT = 0.4;

/**
 * A short piece of the page around the most matching words, split into parts so the matching words can be shown in
 * bold. About 240 characters.
 */
export function snippet(text: string, query: string, extra = "", size = 240): { text: string; hit: boolean }[] {
  const wanted = new Set([...words(query), ...words(extra)]);
  const flat = text.replace(/\s+/g, " ").trim();
  const tokens = [...flat.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    hit: wanted.has(stem(m[0].toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, ""))),
  }));
  // The window with the most different matching words, then the most matches: try each hit as the window's start.
  const hitsAt = tokens.filter((t) => t.hit).map((t) => ({ ...t, word: stem(flat.slice(t.start, t.end).toLowerCase()) }));
  let from = 0;
  let best = [-1, -1];
  for (let j = 0; j < hitsAt.length; j++) {
    const inside = hitsAt.filter((h, i) => i >= j && h.end <= hitsAt[j]!.start + size - LEAD);
    const score = [new Set(inside.map((h) => h.word)).size, inside.length];
    if (score[0]! > best[0]! || (score[0] === best[0] && score[1]! > best[1]!)) {
      best = score;
      from = hitsAt[j]!.start;
    }
  }
  // Start a little before the first hit, at a word boundary.
  let start = Math.max(0, from - LEAD);
  if (start > 0) start = flat.indexOf(" ", start) + 1 || start;
  let end = Math.min(flat.length, start + size);
  if (end < flat.length) end = flat.lastIndexOf(" ", end) > start ? flat.lastIndexOf(" ", end) : end;
  const parts: { text: string; hit: boolean }[] = [];
  let at = start;
  for (const t of tokens) {
    if (t.end <= start || t.start >= end || !t.hit) continue;
    if (t.start > at) parts.push({ text: flat.slice(at, t.start), hit: false });
    parts.push({ text: flat.slice(t.start, t.end), hit: true });
    at = t.end;
  }
  if (at < end) parts.push({ text: flat.slice(at, end), hit: false });
  if (start > 0) parts.unshift({ text: "…", hit: false });
  if (end < flat.length) parts.push({ text: "…", hit: false });
  return parts;
}

