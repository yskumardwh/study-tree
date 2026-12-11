import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Thread } from "@study-tree/contracts";
import type { Mark } from "./marks.ts";

/**
 * Branches in the margin, A (11 Dec, evening): quiet while you read, what you learned when you look.
 * Beside the line of each highlight, a small twig with one leaf per branch from those words.
 * Hover (or click) the leaves, or the highlighted words, and a peek opens: for each branch, its name and the first
 * sentence of its answer (or its key points), with Open; and "+ Ask another" on the same words.
 * Without room (a small window, or a branch card in the margin) the twig is a single leaf.
 * The leaves are a mouse shortcut; the "Branch: …" buttons under each answer stay the keyboard and screen-reader way.
 */
export interface BranchInfo {
  answers: number;
  points: string[] | null;
  /** The first few sentences of the branch's first answer. */
  sentences: string[];
}

/** Branches made from exactly the same words share a twig and a peek. */
export const groupKey = (t: Thread) => (t.anchor ? `${t.anchor.messageId}:${t.anchor.start}:${t.anchor.end}` : t.id);

export interface Peek {
  key: string;
  /** Opened by a click: stays until you click elsewhere, press Esc or open a branch. */
  pinned: boolean;
}

interface Group {
  key: string;
  quote: string;
  branches: Thread[];
  ranges: Range[];
  /** Middle of the highlight's last line, in the scroll box's coordinates. */
  lineY: number;
  top: number;
}

const TWIG_H = 20;
const GAP = 6;
const GUTTER = 12; // between the column and the twig
const MAX_LEAVES = 4;
const PEEK_W = 330;
const HOVER = "branch-hover";

export function MarginNotes(props: {
  marks: Mark[];
  scrollRef: RefObject<HTMLDivElement | null>;
  columnRef: RefObject<HTMLDivElement | null>;
  openBranchId: string | null;
  onOpen: (b: Thread) => void;
  onAskAnother: (b: Thread) => void;
  info: Map<string, BranchInfo>;
  nameOf: (b: Thread) => string;
  /** A branch card fills the margin, or there is little room: one leaf per highlight. */
  compact: boolean;
  /** The highlight under the mouse (its words, or its leaves). */
  hoverKey: string | null;
  onHover: (key: string | null) => void;
  peek: Peek | null;
  onPeek: (peek: Peek | null) => void;
}) {
  const [layout, setLayout] = useState<{ groups: Group[]; left: number; small: boolean }>({ groups: [], left: 0, small: false });
  const twigRefs = useRef(new Map<string, HTMLButtonElement>());
  const peekRef = useRef<HTMLDivElement | null>(null);
  const overPeek = useRef(false);
  const timer = useRef(0);
  const [peekAt, setPeekAt] = useState<{ left: number; top: number; maxH: number } | null>(null);
  const { onPeek, peek, hoverKey } = props;

  useLayoutEffect(() => {
    const box = props.scrollRef.current;
    const col = props.columnRef.current;
    if (!box || !col) return;
    const measure = () => {
      const b = box.getBoundingClientRect();
      const c = col.getBoundingClientRect();
      const left = c.right - b.left;
      const room = box.clientWidth - left - GUTTER;
      const byKey = new Map<string, Omit<Group, "top">>();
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
        });
      }
      let bottom = -Infinity;
      const groups = [...byKey.values()]
        .sort((x, y) => x.lineY - y.lineY)
        .map((g) => {
          const top = Math.max(g.lineY - TWIG_H / 2, bottom + GAP);
          bottom = top + TWIG_H;
          return { ...g, top };
        });
      setLayout({ groups, left, small: room < 90 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(col);
    return () => ro.disconnect();
  }, [props.marks, props.scrollRef, props.columnRef]);

  // The words light up while their leaves or peek are under the mouse (and the other way round).
  const litKey = hoverKey ?? peek?.key ?? null;
  useEffect(() => {
    if (!("highlights" in CSS)) return;
    const g = layout.groups.find((x) => x.key === litKey);
    if (g) CSS.highlights.set(HOVER, new Highlight(...g.ranges));
    else CSS.highlights.delete(HOVER);
  }, [litKey, layout.groups]);
  useEffect(() => () => {
    if ("highlights" in CSS) CSS.highlights.delete(HOVER);
  }, []);

  // Hovering opens the peek after a moment; leaving closes it unless it was clicked open or the mouse is on it.
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (hoverKey && peek?.key !== hoverKey && !peek?.pinned) {
      timer.current = window.setTimeout(() => onPeek({ key: hoverKey, pinned: false }), 350);
    } else if (!hoverKey && peek && !peek.pinned) {
      timer.current = window.setTimeout(() => {
        if (!overPeek.current) onPeek(null);
      }, 300);
    }
    return () => window.clearTimeout(timer.current);
  }, [hoverKey, peek, onPeek]);

  // Esc closes the peek (before anything else that listens for Esc, like the branch).
  useEffect(() => {
    if (!peek) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onPeek(null);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [peek, onPeek]);

  // A clicked-open peek closes on a click anywhere else.
  useEffect(() => {
    if (!peek?.pinned) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (peekRef.current?.contains(t) || twigRefs.current.get(peek.key)?.contains(t)) return;
      if ((t as HTMLElement).closest?.("[data-highlightable]")) return; // a click on the words decides for itself
      onPeek(null);
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [peek, onPeek]);

  // Place the peek beside its twig: to the right when there is room, else to the left over the chat.
  useLayoutEffect(() => {
    const twig = peek ? twigRefs.current.get(peek.key) : undefined;
    if (!twig) return setPeekAt(null);
    const r = twig.getBoundingClientRect();
    const roomRight = window.innerWidth - r.right - 16;
    const left = roomRight >= PEEK_W + 8 ? r.right + 8 : Math.max(8, r.left - PEEK_W - 8);
    const top = Math.max(64, Math.min(r.top - 14, window.innerHeight - 240));
    setPeekAt({ left, top, maxH: window.innerHeight - top - 16 });
  }, [peek, layout]);

  const group = peek ? layout.groups.find((g) => g.key === peek.key) : undefined;
  const shown = new Set<string>();
  const compact = props.compact || layout.small;
  const openKey = layout.groups.find((g) => g.branches.some((b) => b.id === props.openBranchId))?.key ?? null;

  if (layout.groups.length === 0) return null;
  return (
    <>
      <div className="margin-notes" aria-hidden="true">
        {layout.groups.map((g) => {
          const lit = g.key === litKey || g.key === openKey;
          const leaves = compact ? 1 : Math.min(MAX_LEAVES, g.branches.length);
          return (
            <button
              key={g.key}
              type="button"
              tabIndex={-1}
              ref={(el) => {
                if (el) twigRefs.current.set(g.key, el);
                else twigRefs.current.delete(g.key);
              }}
              className={`twig${compact ? " compact" : ""}${lit ? " lit" : ""}`}
              style={{ left: layout.left + (compact ? 4 : GUTTER), top: g.top }}
              title={g.branches.map(props.nameOf).join("\n")}
              onMouseEnter={() => props.onHover(g.key)}
              onMouseLeave={() => props.onHover(null)}
              onClick={() => onPeek(peek?.key === g.key && peek.pinned ? null : { key: g.key, pinned: true })}
            >
              {!compact && <span className="stem" />}
              {Array.from({ length: leaves }, (_, i) => (
                <span key={i} className={`leaf l${i % 3}`} />
              ))}
              {g.branches.length > leaves && <span className="more">{compact ? g.branches.length : `+${g.branches.length - leaves}`}</span>}
            </button>
          );
        })}
      </div>
      {group && peekAt &&
        createPortal(
          <div
            ref={peekRef}
            className="peek"
            role="dialog"
            aria-label={`Branches from “${group.quote}”`}
            style={{ left: peekAt.left, top: peekAt.top, width: PEEK_W, maxHeight: peekAt.maxH }}
            onMouseEnter={() => {
              overPeek.current = true;
              window.clearTimeout(timer.current);
            }}
            onMouseLeave={() => {
              overPeek.current = false;
              if (!peek?.pinned) timer.current = window.setTimeout(() => onPeek(null), 300);
            }}
          >
            <p className="peek-hd">From “{group.quote.length > 60 ? `${group.quote.slice(0, 58)}…` : group.quote}”</p>
            {group.branches.map((b, i) => {
              const info = props.info.get(b.id);
              // Answers to the same words often open the same way: show the first sentence not already shown above.
              const gist = info?.sentences.find((s) => !shown.has(s.toLowerCase())) ?? info?.sentences[0] ?? null;
              if (gist && !info?.points) shown.add(gist.toLowerCase());
              return (
                <div key={b.id} className="peek-item">
                  <button
                    type="button"
                    className={b.id === props.openBranchId ? "peek-open here" : "peek-open"}
                    onClick={() => {
                      onPeek(null);
                      props.onOpen(b);
                    }}
                  >
                    <span className={`leaf l${i % 3}`} aria-hidden="true" />
                    <span className="peek-name">{props.nameOf(b)}</span>
                    <span className="peek-go">Open</span>
                  </button>
                  {info?.points ? (
                    <ul className="peek-points">{info.points.map((p, n) => <li key={n}>{p}</li>)}</ul>
                  ) : gist ? (
                    <p className="peek-ans">{gist}</p>
                  ) : (
                    <p className="peek-ans none">No answer yet.</p>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              className="peek-add"
              onClick={() => {
                onPeek(null);
                props.onAskAnother(group.branches[0]!);
              }}
            >
              + Ask another about “{group.quote.length > 28 ? `${group.quote.slice(0, 26)}…` : group.quote}”
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
