/**
 * Answer check (19 Dec): where each "Check this in your book" mark goes in an answer's markdown.
 * A mark goes right after its sentence, as a link to "#check-N" that AnswerText draws as the mark. A sentence inside
 * a fenced block (a teaching block, a diagram) can't hold a link, so its mark is listed under the answer instead.
 */
export interface CheckMark {
  sentence: string;
  why: string;
}

export const CHECK_HREF = "#check-";

/** Character ranges inside ``` fences. */
function fenced(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const re = /^ {0,3}```.*$/gm;
  let open: number | null = null;
  for (const m of text.matchAll(re)) {
    if (open === null) open = m.index;
    else {
      ranges.push([open, m.index + m[0].length]);
      open = null;
    }
  }
  if (open !== null) ranges.push([open, text.length]);
  return ranges;
}

/** The answer's markdown with marks placed, and the marks that couldn't be placed (shown under the answer). */
export function placeMarks(text: string, marks: CheckMark[]): { text: string; unplaced: number[] } {
  const blocks = fenced(text);
  const inside = (i: number) => blocks.some(([a, b]) => i >= a && i < b);
  const at: { end: number; n: number }[] = [];
  const unplaced: number[] = [];
  marks.forEach((m, n) => {
    let i = text.indexOf(m.sentence);
    while (i !== -1 && inside(i)) i = text.indexOf(m.sentence, i + 1);
    if (i === -1 || !m.sentence) unplaced.push(n);
    else at.push({ end: i + m.sentence.length, n });
  });
  let out = text;
  for (const { end, n } of at.sort((a, b) => b.end - a.end)) {
    out = `${out.slice(0, end)} [Check this in your book](${CHECK_HREF}${n})${out.slice(end)}`;
  }
  return { text: out, unplaced };
}
