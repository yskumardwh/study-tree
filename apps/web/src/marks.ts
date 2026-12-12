import type { Thread } from "@study-tree/contracts";
import { rangeAt, readableText } from "./anchorText.ts";

/**
 * Fix 3 (proposal 10 Dec): text that already has a branch is marked in the answer, and clicking it opens the branch.
 * Marks use the CSS Custom Highlight API: the browser paints them without changing the page's HTML,
 * so React and the markdown renderer are left alone. Clicks are matched to a mark by the caret position.
 */
export interface Mark {
  branch: Thread;
  range: Range;
}

const HIGHLIGHT_NAME = "branch-marks";

/** Finds the anchor's text in one answer: by its stored positions first, then by the quote itself. */
export function locate(answer: HTMLElement, start: number, end: number, quote: string): Range | null {
  // Formulas count as their written form since 12 Dec; a mark saved before then is found by the old count.
  for (const withMaths of [true, false]) {
    const text = readableText(answer, withMaths);
    let from = start;
    let to = end;
    if (text.slice(from, to).trim() !== quote.trim()) {
      const at = text.indexOf(quote);
      if (at === -1) continue;
      from = at;
      to = at + quote.length;
    }
    return rangeAt(answer, from, to, withMaths);
  }
  return null;
}

/**
 * Marks every branch's highlighted text inside `container`; returns the marks for click matching.
 * Nested side chats (12 Dec): marks inside a side chat are painted under their own name ("branch-marks-l2"…), in that level's colour.
 */
export function applyMarks(container: HTMLElement, branches: Thread[], name = HIGHLIGHT_NAME): Mark[] {
  const marks: Mark[] = [];
  for (const branch of branches) {
    const a = branch.anchor;
    if (!a) continue;
    const answer = container.querySelector<HTMLElement>(`[data-highlightable][data-message-id="${CSS.escape(a.messageId)}"]`);
    const range = answer && locate(answer, a.start, a.end, a.quote);
    if (range) marks.push({ branch, range });
  }
  if ("highlights" in CSS) {
    CSS.highlights.set(name, new Highlight(...marks.map((m) => m.range)));
  }
  return marks;
}

let flashTimer = 0;

/** Item 11: "From question 3" shows where a branch came from; its highlight lights up for a moment. */
export function flashRange(range: Range) {
  if (!("highlights" in CSS)) return;
  CSS.highlights.set("branch-flash", new Highlight(range));
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => CSS.highlights.delete("branch-flash"), 1600);
}

export function clearMarks(name = HIGHLIGHT_NAME) {
  if ("highlights" in CSS) CSS.highlights.delete(name);
}

/** The mark under a screen point, if any. */
export function markAt(marks: Mark[], x: number, y: number): Mark | null {
  let node: Node | null = null;
  let offset = 0;
  if (typeof document.caretPositionFromPoint === "function") {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) {
      node = pos.offsetNode;
      offset = pos.offset;
    }
  } else if (typeof document.caretRangeFromPoint === "function") {
    const r = document.caretRangeFromPoint(x, y);
    if (r) {
      node = r.startContainer;
      offset = r.startOffset;
    }
  }
  if (!node) return null;
  for (const m of marks) {
    try {
      if (m.range.isPointInRange(node, offset)) {
        // A caret just after the last letter still counts as "in"; make sure the point is really over the text.
        const inside = [...m.range.getClientRects()].some(
          (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
        );
        if (inside) return m;
      }
    } catch {
      // The node belongs to another document part; not a mark.
    }
  }
  return null;
}
