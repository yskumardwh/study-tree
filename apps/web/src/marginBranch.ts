import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Mark } from "./marks.ts";

/**
 * Side-space A (11 Dec): on a wide screen a branch opens as a card in the right margin, level with the words
 * you highlighted, joined to them by an arrow. The chat column keeps its width and slides left to make room.
 * When the highlight scrolls out of view the card docks to the top or bottom edge and the arrow hides.
 * Where there is not enough room it stays the side panel (and the drawer on a phone).
 */
const COL_W = 704; // --column plus the gutter (measured when the column is there)
/** D (11 Dec): with large text the column is this much wider. */
export const LARGE_EXTRA = 120;
const PAD = 24; // .msgs side padding
const ARROW = 44; // room for the arrow between the column and the card
const EDGE = 12; // gap between the card and the window's right edge
const CARD_MIN = 340;
const CARD_MAX = 520;
const CARD_H_MAX = 680;

/** Is there room for the card beside the column, in a main area this wide (without a branch panel)? */
export function marginFits(mainWidth: number, large = false): boolean {
  return mainWidth - PAD - COL_W - (large ? LARGE_EXTRA : 0) - ARROW - EDGE >= CARD_MIN;
}

/** The card may use the chat's right padding; what is left over is shared out on both sides. */
function geometry(boxWidth: number, colW: number) {
  const room = boxWidth - PAD - colW - ARROW - EDGE;
  const cardW = Math.min(CARD_MAX, room);
  const colX = Math.max(0, Math.floor((room - cardW) / 2));
  return { cardW, colX };
}

export interface MarginLayout {
  /** How far the column sits from the left of the chat area (instead of being centred). */
  colX: number;
  card: { left: number; top: number; width: number; height: number };
  /** From the end of the highlighted line to the card; null when the line is out of view. */
  arrow: { x0: number; y0: number; x1: number; y1: number } | null;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The middle of the last line of a branch's highlight, in window coordinates. */
export function lineYOf(marks: Mark[], branchId: string | null | undefined): number | null {
  const mark = branchId ? marks.find((m) => m.branch.id === branchId) : undefined;
  const last = mark ? [...mark.range.getClientRects()].filter((r) => r.width > 0).at(-1) : undefined;
  return last ? (last.top + last.bottom) / 2 : null;
}

export function useMarginBranch(
  on: boolean,
  msgsRef: RefObject<HTMLDivElement | null>,
  marks: Mark[],
  branchId: string | null,
): MarginLayout | null {
  const [layout, setLayout] = useState<MarginLayout | null>(null);
  const frame = useRef(0);

  const measure = useCallback(() => {
    const box = msgsRef.current;
    if (!on || !box) return setLayout(null);
    const b = box.getBoundingClientRect();
    const colW = (box.querySelector(":scope > .col") as HTMLElement | null)?.offsetWidth ?? COL_W;
    const { cardW, colX } = geometry(box.clientWidth, colW);
    const colRight = b.left + PAD + colX + colW;
    const left = colRight + ARROW;
    const top0 = b.top + 12;
    const bottom = b.bottom - 12;
    const height = Math.max(200, Math.min(CARD_H_MAX, bottom - top0));
    const lineY = lineYOf(marks, branchId);
    const top = lineY === null ? top0 : clamp(lineY - 90, top0, Math.max(top0, bottom - height));
    const seen = lineY !== null && lineY >= b.top + 4 && lineY <= b.bottom - 4;
    const next: MarginLayout = {
      colX,
      card: { left, top: Math.round(top), width: cardW, height },
      arrow: seen ? { x0: colRight + 4, y0: lineY, x1: left - 3, y1: clamp(lineY, top + 28, top + height - 28) } : null,
    };
    setLayout((was) => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [on, msgsRef, marks, branchId]);

  useLayoutEffect(() => {
    measure();
    if (!on) return;
    const box = msgsRef.current;
    const soon = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(measure);
    };
    box?.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    const ro = new ResizeObserver(soon);
    if (box) ro.observe(box);
    // The column moves once colX is applied: measure again after that layout.
    soon();
    return () => {
      cancelAnimationFrame(frame.current);
      box?.removeEventListener("scroll", soon);
      window.removeEventListener("resize", soon);
      ro.disconnect();
    };
  }, [on, measure, msgsRef]);

  return on ? layout : null;
}
