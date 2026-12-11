import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Thread } from "@study-tree/contracts";
import type { Mark } from "./marks.ts";

/**
 * Branches in the margin (2a, 11 Dec): one note per highlight, numbered like a footnote, with no arrows.
 * The highlighted words get a small number; the note beside their line has the same number, the words,
 * and one row per branch from them (with its key points, if made). Hover the words or the note and both light up.
 * "+ Ask another" starts a new branch on the same words. Notes that would overlap move down; the numbers keep them clear.
 * Without room for notes (a small window, or a branch card in the margin) only the numbers show; a number opens its branch.
 * These are shortcuts for the mouse; the "Branch: …" buttons under each answer stay the keyboard and screen-reader way.
 */
export interface BranchInfo {
  answers: number;
  points: string[] | null;
}

/** Branches made from exactly the same words share a note. */
export const groupKey = (t: Thread) => (t.anchor ? `${t.anchor.messageId}:${t.anchor.start}:${t.anchor.end}` : t.id);

interface Group {
  key: string;
  number: number;
  quote: string;
  branches: Thread[];
  ranges: Range[];
  /** Middle of the highlight's last line, and its right end (badge position), in the scroll box's coordinates. */
  lineY: number;
  badgeX: number;
  badgeY: number;
  top: number;
}

const ROW_H = 30;
const GAP = 10;
const GUTTER = 22; // between the column and the notes
const NOTE_MAX = 260;
const NOTE_MIN = 150;
const EDGE = 16;
const HOVER = "branch-hover";

export function MarginNotes(props: {
  marks: Mark[];
  scrollRef: RefObject<HTMLDivElement | null>;
  columnRef: RefObject<HTMLDivElement | null>;
  openBranchId: string | null;
  onOpen: (b: Thread) => void;
  onAskAnother: (b: Thread) => void;
  info: Map<string, BranchInfo>;
  /** A branch card fills the margin: numbers only. */
  compact: boolean;
  hoverKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const [layout, setLayout] = useState<{ groups: Group[]; left: number; wide: boolean; noteW: number }>({ groups: [], left: 0, wide: false, noteW: NOTE_MAX });
  const [heights, setHeights] = useState<Record<string, number>>({});
  const noteRefs = useRef(new Map<string, HTMLDivElement>());

  useLayoutEffect(() => {
    const box = props.scrollRef.current;
    const col = props.columnRef.current;
    if (!box || !col) return;
    const measure = () => {
      const b = box.getBoundingClientRect();
      const c = col.getBoundingClientRect();
      const left = c.right - b.left;
      const noteW = Math.min(NOTE_MAX, box.clientWidth - left - GUTTER - EDGE);
      const wide = !props.compact && noteW >= NOTE_MIN;
      const byKey = new Map<string, Omit<Group, "number" | "top">>();
      for (const m of props.marks) {
        const key = groupKey(m.branch);
        const got = byKey.get(key);
        if (got) {
          got.branches.push(m.branch);
          continue;
        }
        const last = [...m.range.getClientRects()].filter((r) => r.width > 0).at(-1);
        if (!last) continue;
        byKey.set(key, {
          key,
          quote: m.branch.anchor?.quote ?? m.branch.title,
          branches: [m.branch],
          ranges: [m.range],
          lineY: (last.top + last.bottom) / 2 - b.top + box.scrollTop,
          badgeX: last.right - b.left + box.scrollLeft,
          badgeY: last.top - b.top + box.scrollTop,
        });
      }
      const sorted = [...byKey.values()].sort((x, y) => x.lineY - y.lineY || x.badgeX - y.badgeX);
      let bottom = -Infinity;
      const groups = sorted.map((g, i) => {
        const top = Math.max(g.lineY - 14, bottom + GAP);
        bottom = top + (heights[g.key] ?? ROW_H * (g.branches.length + 1));
        return { ...g, number: i + 1, top };
      });
      setLayout({ groups, left, wide, noteW });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(col);
    return () => ro.disconnect();
  }, [props.marks, props.scrollRef, props.columnRef, props.compact, heights]);

  // Notes differ in height (more branches, key points): measure them, then place again so none overlap.
  useLayoutEffect(() => {
    const next: Record<string, number> = {};
    for (const [key, el] of noteRefs.current) next[key] = el.offsetHeight;
    const same = Object.keys(next).length === Object.keys(heights).length && Object.entries(next).every(([k, v]) => heights[k] === v);
    if (!same) setHeights(next);
  });

  // Hovering a note lights up its words (the words light up the note through hoverKey, set by the chat).
  useEffect(() => {
    if (!("highlights" in CSS)) return;
    const g = layout.groups.find((x) => x.key === props.hoverKey);
    if (g) CSS.highlights.set(HOVER, new Highlight(...g.ranges));
    else CSS.highlights.delete(HOVER);
  }, [props.hoverKey, layout.groups]);
  useEffect(() => () => {
    if ("highlights" in CSS) CSS.highlights.delete(HOVER);
  }, []);

  if (layout.groups.length === 0) return null;
  const openKey = layout.groups.find((g) => g.branches.some((b) => b.id === props.openBranchId))?.key ?? null;
  return (
    <div className="margin-notes" aria-hidden="true">
      {layout.groups.map((g) => {
        const on = g.key === props.hoverKey || g.key === openKey;
        return (
          <button
            key={`n-${g.key}`}
            type="button"
            tabIndex={-1}
            className={on ? "sn-badge on" : "sn-badge"}
            style={{ left: g.badgeX - 7, top: g.badgeY - 12 }} // above the end of the words, like a footnote mark
            title={g.branches.length === 1 ? `Open branch: ${g.branches[0]!.title}` : `${g.branches.length} branches from these words`}
            onMouseEnter={() => props.onHover(g.key)}
            onMouseLeave={() => props.onHover(null)}
            onClick={() => props.onOpen(g.branches.find((b) => b.id === props.openBranchId) ?? g.branches[0]!)}
          >
            {g.number}
          </button>
        );
      })}
      {layout.wide &&
        layout.groups.map((g) => (
          <div
            key={g.key}
            className={g.key === props.hoverKey || g.key === openKey ? "sn on" : "sn"}
            style={{ left: layout.left + GUTTER, top: g.top, width: layout.noteW }}
            ref={(el) => {
              if (el) noteRefs.current.set(g.key, el);
              else noteRefs.current.delete(g.key);
            }}
            onMouseEnter={() => props.onHover(g.key)}
            onMouseLeave={() => props.onHover(null)}
          >
            <div className="sn-hd">
              <span className="sn-num">{g.number}</span>
              <span className="sn-quote">“{g.quote}”</span>
            </div>
            {g.branches.map((b) => {
              const info = props.info.get(b.id);
              return (
                <div key={b.id} className="sn-branch">
                  <button
                    type="button"
                    tabIndex={-1}
                    className={b.id === props.openBranchId ? "sn-row here" : "sn-row"}
                    title={`Open branch: ${b.title}`}
                    onClick={() => props.onOpen(b)}
                  >
                    <span className="sn-title">{b.title}</span>
                    {info && <small>{info.answers} {info.answers === 1 ? "answer" : "answers"}</small>}
                  </button>
                  {info?.points && (
                    <ul className="sn-points" onClick={() => props.onOpen(b)}>
                      {info.points.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  )}
                </div>
              );
            })}
            <button type="button" tabIndex={-1} className="sn-add" onClick={() => props.onAskAnother(g.branches[0]!)}>
              + Ask another
            </button>
          </div>
        ))}
    </div>
  );
}
