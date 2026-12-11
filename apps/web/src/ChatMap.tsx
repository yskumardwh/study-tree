import type { Thread } from "@study-tree/contracts";
import { shorten, type OutlineItem } from "./outline.ts";

/**
 * Map view (proposal 10 Dec, 2b): the main chat runs down the left, branches hang off to the right
 * from the answer they came from. Branches are one level deep in v0, so the layout is simple arithmetic.
 */
const W = 250; // node width
const H = 78; // node height (label + two lines of text)
const GAP = 22; // space between rows
const QX = 32; // question column
const BX = QX + W + 90; // branch column
const TOP = 28;

export function ChatMap(props: {
  items: OutlineItem[];
  openBranchId: string | null;
  onJump: (messageId: string) => void;
  onOpenBranch: (thread: Thread) => void;
}) {
  const rows: { item: OutlineItem; y: number; branchYs: number[] }[] = [];
  let y = TOP;
  for (const item of props.items) {
    const branchYs = item.branches.map((_, i) => y + i * (H + GAP));
    rows.push({ item, y, branchYs });
    y += Math.max(1, item.branches.length) * (H + GAP);
  }
  const height = Math.max(y, 200);
  const width = BX + W + 40;

  if (props.items.length === 0) {
    return <p className="muted map-empty">The map fills in as you ask questions.</p>;
  }

  return (
    <div className="map" role="region" aria-label="Chat map">
      <div className="map-canvas" style={{ width, height }}>
        <svg width={width} height={height} aria-hidden="true">
          {rows.slice(1).map((r, i) => (
            <path key={`q${i}`} className="map-line" d={`M ${QX + W / 2} ${rows[i]!.y + H} V ${r.y}`} />
          ))}
          {rows.flatMap((r) =>
            r.branchYs.map((by, i) => {
              const x1 = QX + W;
              const y1 = r.y + H / 2;
              const y2 = by + H / 2;
              const mid = (x1 + BX) / 2;
              return (
                <path
                  key={r.item.branches[i]!.id}
                  className="map-line branch"
                  d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${BX} ${y2}`}
                />
              );
            }),
          )}
        </svg>
        {rows.map((r, n) => (
          <button
            key={r.item.question.id}
            type="button"
            className="node"
            style={{ left: QX, top: r.y, width: W, height: H }}
            onClick={() => props.onJump(r.item.question.id)}
            aria-label={`Question ${n + 1}: ${r.item.question.content}`}
          >
            <small>
              Question {n + 1}
              {!r.item.answer && <span className="node-tag">no answer</span>}
            </small>
            <span>{shorten(r.item.question.content, 70)}</span>
          </button>
        ))}
        {rows.flatMap((r) =>
          r.item.branches.map((b, i) => (
            <button
              key={b.id}
              type="button"
              className={b.id === props.openBranchId ? "node br here" : "node br"}
              style={{ left: BX, top: r.branchYs[i], width: W, height: H }}
              onClick={() => props.onOpenBranch(b)}
              aria-label={`Branch: ${b.title}`}
              aria-current={b.id === props.openBranchId ? "true" : undefined}
            >
              <small>Branch · “{shorten(b.anchor?.quote ?? "", 28)}”</small>
              <span>{shorten(b.title, 70)}</span>
            </button>
          )),
        )}
      </div>
    </div>
  );
}
