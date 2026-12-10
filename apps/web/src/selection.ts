/** Text the learner selected inside one answer, ready to become a branch anchor. */
export interface PendingHighlight {
  messageId: string;
  start: number;
  end: number;
  quote: string;
  /** Where to show the "Ask about this" button (viewport pixels). */
  top: number;
  left: number;
}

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
  const range = sel.getRangeAt(0);
  const answerOf = (n: Node) =>
    (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-highlightable]") ?? null;
  const answer = answerOf(range.startContainer);
  if (!answer || answer !== answerOf(range.endContainer) || !container.contains(answer)) return null;
  const messageId = answer.dataset.messageId;
  const raw = range.toString();
  const quote = raw.trim().slice(0, MAX_QUOTE);
  if (!messageId || !quote) return null;

  const before = document.createRange();
  before.selectNodeContents(answer);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length + (raw.length - raw.trimStart().length);
  const box = range.getBoundingClientRect();
  return { messageId, start, end: start + quote.length, quote, top: box.bottom + 6, left: box.left + box.width / 2 };
}
