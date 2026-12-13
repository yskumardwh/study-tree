import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import type { Thread } from "@study-tree/contracts";
import { branchName } from "./names.ts";
import { shorten, type OutlineItem } from "./outline.ts";

/**
 * The open chat as a branch graph (12 Dec), drawn like Git's main and feature branches:
 * the main chat is the first lane, each question a dot on it (numbered as in the chat); a side chat branches
 * off into its own lane, a side chat inside it into the next; a side chat brought back merges back into the
 * lane it came from with a ✓. A long answer's sections show under the question you are reading.
 * The rows are the same buttons as before; the lanes are drawn over them from the rows' positions.
 */

/** Lane colours on the dark sidebar: main, then levels 1 to 5 (the side chat colours). */
const LANE = ["#8fe0cf", "#f5c84c", "#3cc2b1", "#97a9ec", "#d995c8", "#f0a64a"];
const X0 = 10;
const LANE_W = 18;
/** From a row's top to its dot: the middle of the first line. */
const DOT_Y = 13;
const laneX = (lane: number) => X0 + lane * LANE_W;

interface Drawn { w: number; h: number; paths: { d: string; c: string }[]; dots: { x: number; y: number; kind: string; c: string; here: boolean }[] }

export function ChatTree(props: {
  items: OutlineItem[];
  openBranchId: string | null;
  readingId: string | null;
  onJump: (messageId: string) => void;
  onSection: (answerId: string, index: number) => void;
  onOpenBranch: (thread: Thread) => void;
  /** Nested side chats (12 Dec): side chats inside each side chat. */
  nested?: Map<string, Thread[]> | undefined;
  /** Bring back (12 Dec): side chats that merged back. */
  broughtIds?: Set<string> | undefined;
  onMap?: (() => void) | undefined;
}) {
  const ref = useRef<HTMLUListElement | null>(null);
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const brought = props.broughtIds ?? new Set<string>();

  // The deepest lane in use sets where every row's text starts, as in git log --graph.
  let maxLane = 0;
  const depth = (b: Thread, level: number): void => {
    maxLane = Math.max(maxLane, level);
    for (const k of props.nested?.get(b.id) ?? []) depth(k, level + 1);
  };
  for (const it of props.items) for (const b of it.branches) depth(b, 1);
  const pad = laneX(maxLane) + 14;

  const branchRow = (b: Thread, level: number, from: string, owner: string): ReactElement => {
    const kids = props.nested?.get(b.id) ?? [];
    const isOpen = b.id === props.openBranchId;
    const asked = b.questionCount ?? 0;
    return (
      <li key={b.id} className={level > 1 ? "t-leaf nested" : "t-leaf"} data-level={level}>
        <button
          type="button"
          className={b.id === props.openBranchId ? "row br here" : "row br"}
          aria-current={b.id === props.openBranchId ? "true" : undefined}
          aria-label={`Branch: ${branchName(b)}`}
          onClick={() => props.onOpenBranch(b)}
          title={branchName(b)}
          data-g={`b:${b.id}`}
          data-lane={level}
          data-from={from}
          data-owner={`b:${b.id}`}
          data-here={b.id === props.openBranchId ? "" : undefined}
        >
          <span className="g-text">
            <span className="txt">{branchName(b)}</span>
            {asked > 1 && <span className="g-count">{asked} questions</span>}
          </span>
        </button>
        {isOpen && <span className="here-tag">You are here</span>}
        {kids.length > 0 && (
          <ul aria-label={`Side chats inside ${branchName(b)}`}>{kids.map((k) => branchRow(k, level + 1, `b:${b.id}`, `b:${b.id}`))}</ul>
        )}
        {brought.has(b.id) && (
          <p className="g-merge" data-g={`m:${b.id}`} data-lane={level - 1} data-owner={owner} data-merge={`b:${b.id}`}>
            ✓ Brought back{b.anchor ? ` “${shorten(b.anchor.quote.replace(/\s+/g, " ").trim(), 32)}”` : ""}
          </p>
        )}
      </li>
    );
  };

  // Draw the lanes from where the rows are.
  useLayoutEffect(() => {
    const ul = ref.current;
    if (!ul) return;
    const draw = () => {
      const box = ul.getBoundingClientRect();
      const rows = [...ul.querySelectorAll<HTMLElement>("[data-g]")];
      const at = new Map<string, { y: number; lane: number; el: HTMLElement }>();
      for (const el of rows) {
        at.set(el.dataset.g!, { y: el.getBoundingClientRect().top - box.top + DOT_Y, lane: Number(el.dataset.lane), el });
      }
      const paths: Drawn["paths"] = [];
      const dots: Drawn["dots"] = [];
      // Each lane's owner (main, or a side chat) has a line from its first row to its last row.
      const span = new Map<string, { y0: number; y1: number }>();
      for (const [, r] of at) {
        const owner = r.el.dataset.owner ?? "main";
        const s = span.get(owner);
        if (!s) span.set(owner, { y0: r.y, y1: r.y });
        else {
          s.y0 = Math.min(s.y0, r.y);
          s.y1 = Math.max(s.y1, r.y);
        }
      }
      for (const [owner, s] of span) {
        if (s.y1 <= s.y0) continue;
        const lane = owner === "main" ? 0 : (at.get(owner)?.lane ?? 0);
        paths.push({ d: `M${laneX(lane)} ${s.y0} L${laneX(lane)} ${s.y1}`, c: LANE[lane]! });
      }
      for (const [, r] of at) {
        const x = laneX(r.lane);
        const c = LANE[r.lane]!;
        const from = r.el.dataset.from ? at.get(r.el.dataset.from) : undefined;
        if (from) {
          // Branching off: from the row it came from, out to its own lane.
          const x0 = laneX(from.lane);
          const bend = Math.min(r.y, from.y + 22);
          paths.push({ d: `M${x0} ${from.y} C${x0} ${from.y + 12} ${x} ${from.y + 8} ${x} ${bend} L${x} ${r.y}`, c });
        }
        const merged = r.el.dataset.merge ? at.get(r.el.dataset.merge) : undefined;
        if (merged) {
          // Bringing back: down its own lane, then into the lane it came from.
          const xs = laneX(merged.lane);
          const bend = Math.max(merged.y, r.y - 16);
          paths.push({ d: `M${xs} ${merged.y} L${xs} ${bend} C${xs} ${r.y - 4} ${x} ${r.y - 8} ${x} ${r.y}`, c: LANE[merged.lane]! });
        }
        const kind = r.el.dataset.g!.slice(0, 1);
        if (kind === "s") continue; // sections: on the main line, no dot
        dots.push({ x, y: r.y, kind, c, here: r.el.dataset.here !== undefined });
      }
      setDrawn({ w: pad, h: box.height, paths, dots });
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(ul);
    return () => ro.disconnect();
  }, [props.items, props.nested, props.openBranchId, props.readingId, props.broughtIds, pad]);

  if (props.items.length === 0) return null;
  const branchHere = props.openBranchId !== null;
  return (
    <div className="graph-wrap">
      <div className="g-body">
        {drawn && (
          <svg className="g-lanes" width={drawn.w} height={drawn.h} viewBox={`0 0 ${drawn.w} ${drawn.h}`} aria-hidden="true">
            {drawn.paths.map((p, i) => <path key={i} d={p.d} stroke={p.c} />)}
            {drawn.dots.map((d, i) => (
              <g key={`d${i}`}>
                {d.here && <circle cx={d.x} cy={d.y} r={8.5} className="g-ring" />}
                {d.kind === "q" && <circle cx={d.x} cy={d.y} r={5} className="g-q" stroke={d.c} />}
                {d.kind === "b" && <circle cx={d.x} cy={d.y} r={5} fill={d.c} />}
                {d.kind === "m" && (
                  <>
                    <circle cx={d.x} cy={d.y} r={6} fill={d.c} />
                    <text x={d.x} y={d.y + 3.5} className="g-tick">✓</text>
                  </>
                )}
              </g>
            ))}
          </svg>
        )}
        <ul ref={ref} className="tree graph" aria-label="Chat outline" style={{ "--gpad": `${pad}px` } as CSSProperties}>
          {props.items.map((item) => {
            const here = item.question.id === props.readingId;
            return (
              <li key={item.question.id} className={here ? "t-q here" : "t-q"}>
                <button
                  type="button"
                  className="row q-row"
                  onClick={() => props.onJump(item.question.id)}
                  title={item.label}
                  data-g={`q:${item.question.id}`}
                  data-lane={0}
                  data-owner="main"
                  data-here={here && !branchHere ? "" : undefined}
                >
                  <span className="num" aria-hidden="true">{item.number}</span>
                  <span className="txt">{shorten(item.label, 140)}</span>
                  {!item.answer && <span className="row-tag">no answer</span>}
                </button>
                {here && !branchHere && <span className="here-tag">You are here</span>}
                {/* Refine 3: section headings only under the question you are reading; side chats always. */}
                {item.parts.some((p) => here || p.kind === "branch") && (
                  <ul>
                    {item.parts.filter((p) => here || p.kind === "branch").map((p) =>
                      p.kind === "branch" ? (
                        branchRow(p.thread, 1, `q:${item.question.id}`, "main")
                      ) : (
                        <li key={`s${p.index}`} className="t-sec">
                          <button
                            type="button"
                            className="row sec"
                            onClick={() => item.answer && props.onSection(item.answer.id, p.index)}
                            data-g={`s:${item.question.id}:${p.index}`}
                            data-lane={0}
                            data-owner="main"
                          >
                            <span className="txt">{p.text}</span>
                          </button>
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
