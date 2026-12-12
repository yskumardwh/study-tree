/** Text the learner selected inside one answer, ready to become a branch anchor. */
export interface PendingHighlight {
  messageId: string;
  start: number;
  end: number;
  quote: string;
  /** Nested side chats (12 Dec): the side chat the words are in (absent: the main chat). */
  threadId?: string;
  /** Where to show the "Ask about this" button (viewport pixels). */
  top: number;
  left: number;
}

import { offsetAt, readableText } from "./anchorText.ts";

const MAX_QUOTE = 2000;

/**
 * Reads the current selection. It counts only when it starts and ends inside the same
 * answer (an element with data-highlightable and data-message-id) within `container`.
 * Positions are character offsets in that answer's visible text; the quote is stored too,
 * so the highlight can be found again by its text if the positions ever shift (proposal risk 2).
 */
export function readHighlight(container: HTMLElement): PendingHighlight | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0).cloneRange();
  // A selection that starts or ends inside a formula takes the whole formula.
  const mathOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(".katex") ?? null;
  const m0 = mathOf(range.startContainer);
  if (m0) range.setStartBefore(m0);
  const m1 = mathOf(range.endContainer);
  if (m1) range.setEndAfter(m1);
  const answerOf = (n: Node) =>
    (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-highlightable]") ?? null;
  const answer = answerOf(range.startContainer);
  if (!answer || answer !== answerOf(range.endContainer) || !container.contains(answer)) return null;
  const messageId = answer.dataset.messageId;
  // Positions count only the answer's readable text (not code-block buttons or diagrams: anchorText.ts).
  const from = offsetAt(answer, range.startContainer, range.startOffset);
  const to = offsetAt(answer, range.endContainer, range.endOffset);
  const raw = readableText(answer).slice(from, to);
  const quote = raw.trim().slice(0, MAX_QUOTE);
  if (!messageId || !quote) return null;
  const start = from + (raw.length - raw.trimStart().length);
  const box = range.getBoundingClientRect();
  // Item 5 (UI pass 2): above the selection, so it never covers the next line; below only when there is no room.
  const top = box.top - 40 >= 8 ? box.top - 40 : box.bottom + 6;
  return { messageId, start, end: start + quote.length, quote, top, left: box.left + box.width / 2 };
}
