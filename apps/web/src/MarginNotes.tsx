import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Thread } from "@study-tree/contracts";
import type { Mark } from "./marks.ts";

/**
 * Item 2 (UI pass 2): each highlight with a branch gets a tab in the right margin, level with the line it ends on,
 * and a pen-style arrow from the end of that line to the tab. Click the tab to open the branch.
 * Tabs never overlap: a tab that would, moves down, and its arrow bends to reach it.
 * With no room in the margin (a branch open, a small window) a yellow dot at the line's end does the same job.
 * Side-space 2 (11 Dec): a branch with key points shows them under its tab, as a sticky note, so you revise while you read.
 * These are shortcuts for the mouse; the "Branch: …" buttons under each answer stay the keyboard and screen-reader way.
 */
interface Placed {
  branch: Thread;
  lineY: number;
  top: number;
}

const TAB_H = 26;
const GAP = 8;
const ARROW_W = 42;
const TAB_MAX = 172;
const NOTE_MAX = 250;
const TAB_MIN = 110;
const EDGE = 16;

export function MarginNotes(props: {
  marks: Mark[];
  scrollRef: RefObject<HTMLDivElement | null>;
  columnRef: RefObject<HTMLDivElement | null>;
  openBranchId: string | null;
  onOpen: (b: Thread) => void;
  /** Key points by branch id: shown as sticky notes when there is room. */
  notes: Map<string, string[]>;
  /** A branch card fills the margin: dots only. */
  compact: boolean;
}) {
  const [layout, setLayout] = useState<{ placed: Placed[]; left: number; wide: boolean; tabW: number }>({ placed: [], left: 0, wide: false, tabW: TAB_MAX });
  const [heights, setHeights] = useState<Record<string, number>>({});
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const withNotes = props.marks.some((m) => props.notes.has(m.branch.id));

  useLayoutEffect(() => {
    const box = props.scrollRef.current;
    const col = props.columnRef.current;
    if (!box || !col) return;
    const measure = () => {
      const b = box.getBoundingClientRect();
      const c = col.getBoundingClientRect();
      const left = c.right - b.left;
      const tabW = Math.min(withNotes ? NOTE_MAX : TAB_MAX, box.clientWidth - left - ARROW_W - EDGE - 4);
      const wide = !props.compact && tabW >= TAB_MIN;
      const rows = props.marks
        .map((m) => {
          const rects = [...m.range.getClientRects()].filter((r) => r.width > 0);
          const last = rects.at(-1);
          return last ? { branch: m.branch, lineY: (last.top + last.bottom) / 2 - b.top + box.scrollTop } : null;
        })
        .filter((r): r is { branch: Thread; lineY: number } => r !== null)
        .sort((x, y) => x.lineY - y.lineY);
      let bottom = -Infinity;
      const placed = rows.map((r) => {
        const top = wide ? Math.max(r.lineY - TAB_H / 2, bottom + GAP) : r.lineY - TAB_H / 2;
        bottom = top + (heights[r.branch.id] ?? TAB_H);
        return { ...r, top };
      });
      setLayout({ placed, left, wide, tabW });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(col);
    return () => ro.disconnect();
  }, [props.marks, props.scrollRef, props.columnRef, props.compact, heights, withNotes]);

  // Sticky notes are taller than a tab: measure them, then place again so none overlap.
  useLayoutEffect(() => {
    const next: Record<string, number> = {};
    for (const [id, el] of itemRefs.current) next[id] = el.offsetHeight;
    const same = Object.keys(next).length === Object.keys(heights).length && Object.entries(next).every(([k, v]) => heights[k] === v);
    if (!same) setHeights(next);
  });

  if (layout.placed.length === 0) return null;
  return (
    <div className="margin-notes" aria-hidden="true">
      {layout.placed.map((p) => {
        const here = p.branch.id === props.openBranchId;
        if (!layout.wide) {
          if (here && props.compact) return null; // its card and arrow show where it is
          return (
            <button
              key={p.branch.id}
              type="button"
              tabIndex={-1}
              className={here ? "m-dot here" : "m-dot"}
              style={{ left: layout.left + 4, top: p.lineY - 5 }}
              title={`Open branch: ${p.branch.title}`}
              onClick={() => props.onOpen(p.branch)}
            />
          );
        }
        const tabY = p.top + TAB_H / 2;
        const top = Math.min(p.lineY, tabY) - 14;
        const y0 = p.lineY - top;
        const y1 = tabY - top;
        const h = Math.abs(tabY - p.lineY) + 28;
        const points = props.notes.get(p.branch.id);
        return (
          <div key={p.branch.id}>
            <svg className="m-arrow" style={{ left: layout.left + 4, top }} width={ARROW_W} height={h}>
              <path d={`M2 ${y0} C ${ARROW_W * 0.35} ${y0 - 10}, ${ARROW_W * 0.6} ${y1 - 10}, ${ARROW_W - 4} ${y1}`} />
              <path d={`M${ARROW_W - 10} ${y1 - 5} L${ARROW_W - 3} ${y1} L${ARROW_W - 11} ${y1 + 3}`} />
            </svg>
            <div
              className={points ? "m-item with-note" : "m-item"}
              style={{ left: layout.left + 4 + ARROW_W, top: p.top, width: layout.tabW }}
              ref={(el) => {
                if (el) itemRefs.current.set(p.branch.id, el);
                else itemRefs.current.delete(p.branch.id);
              }}
            >
              <button
                type="button"
                tabIndex={-1}
                className={here ? "m-tab here" : "m-tab"}
                title={`Open branch: ${p.branch.title}`}
                onClick={() => props.onOpen(p.branch)}
              >
                {p.branch.title}
              </button>
              {points && (
                <div className="m-note" title={`Open branch: ${p.branch.title}`} onClick={() => props.onOpen(p.branch)}>
                  {points.map((pt, i) => <p key={i}>{pt}</p>)}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
