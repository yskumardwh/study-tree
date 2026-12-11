import { useLayoutEffect, useState, type RefObject } from "react";
import type { Thread } from "@study-tree/contracts";
import type { Mark } from "./marks.ts";

/**
 * Item 2 (UI pass 2): each highlight with a branch gets a tab in the right margin, level with the line it ends on,
 * and a pen-style arrow from the end of that line to the tab. Click the tab to open the branch.
 * Tabs never overlap: a tab that would, moves down, and its arrow bends to reach it.
 * With no room in the margin (a branch open, a small window) a yellow dot at the line's end does the same job.
 * These are shortcuts for the mouse; the "Branch: …" buttons under each answer stay the keyboard and screen-reader way.
 */
interface Placed {
  branch: Thread;
  lineY: number;
  tabY: number;
}

const TAB_H = 26;
const GAP = 6;
const ARROW_W = 42;
const TAB_MAX = 172;
const TAB_MIN = 110;
const EDGE = 16;

export function MarginNotes(props: {
  marks: Mark[];
  scrollRef: RefObject<HTMLDivElement | null>;
  columnRef: RefObject<HTMLDivElement | null>;
  openBranchId: string | null;
  onOpen: (b: Thread) => void;
}) {
  const [layout, setLayout] = useState<{ placed: Placed[]; left: number; wide: boolean; tabW: number }>({ placed: [], left: 0, wide: false, tabW: TAB_MAX });

  useLayoutEffect(() => {
    const box = props.scrollRef.current;
    const col = props.columnRef.current;
    if (!box || !col) return;
    const measure = () => {
      const b = box.getBoundingClientRect();
      const c = col.getBoundingClientRect();
      const left = c.right - b.left;
      const tabW = Math.min(TAB_MAX, box.clientWidth - left - ARROW_W - EDGE - 4);
      const wide = tabW >= TAB_MIN;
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
        const tabY = wide ? Math.max(r.lineY, bottom + TAB_H / 2 + GAP + TAB_H / 2) : r.lineY;
        bottom = tabY + TAB_H / 2;
        return { ...r, tabY };
      });
      setLayout({ placed, left, wide, tabW });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(col);
    return () => ro.disconnect();
  }, [props.marks, props.scrollRef, props.columnRef]);

  if (layout.placed.length === 0) return null;
  return (
    <div className="margin-notes" aria-hidden="true">
      {layout.placed.map((p) => {
        const here = p.branch.id === props.openBranchId;
        if (!layout.wide) {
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
        const top = Math.min(p.lineY, p.tabY) - 14;
        const y0 = p.lineY - top;
        const y1 = p.tabY - top;
        const h = Math.abs(p.tabY - p.lineY) + 28;
        return (
          <div key={p.branch.id}>
            <svg className="m-arrow" style={{ left: layout.left + 4, top }} width={ARROW_W} height={h}>
              <path d={`M2 ${y0} C ${ARROW_W * 0.35} ${y0 - 10}, ${ARROW_W * 0.6} ${y1 - 10}, ${ARROW_W - 4} ${y1}`} />
              <path d={`M${ARROW_W - 10} ${y1 - 5} L${ARROW_W - 3} ${y1} L${ARROW_W - 11} ${y1 + 3}`} />
            </svg>
            <button
              type="button"
              tabIndex={-1}
              className={here ? "m-tab here" : "m-tab"}
              style={{ left: layout.left + 4 + ARROW_W, top: p.tabY - TAB_H / 2, width: layout.tabW, height: TAB_H }}
              title={`Open branch: ${p.branch.title}`}
              onClick={() => props.onOpen(p.branch)}
            >
              {p.branch.title}
            </button>
          </div>
        );
      })}
    </div>
  );
}
