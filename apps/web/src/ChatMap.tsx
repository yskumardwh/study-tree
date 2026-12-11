import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Thread } from "@study-tree/contracts";
import { shorten, type OutlineItem } from "./outline.ts";

/**
 * Map view (proposal 10 Dec, 2b): the main chat runs down the left, branches hang off to the right
 * from the answer they came from. Branches are one level deep in v0, so the layout is simple arithmetic.
 * The map pans and zooms like a canvas: drag the background, wheel to scroll, Ctrl+wheel or the buttons to zoom,
 * arrow keys and + / − when the map has focus.
 */
const W = 250; // node width
const H = 78; // node height (label + two lines of text)
const GAP = 22; // space between rows
const QX = 32; // question column
const BX = QX + W + 90; // branch column
const TOP = 28;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2;
const PAN_STEP = 60;

interface View {
  x: number;
  y: number;
  z: number;
}

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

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

  const boxRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, z: 1 });
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  /** Whole map in view: zoomed out only if it does not fit, never zoomed in. */
  function fit() {
    const box = boxRef.current;
    if (!box) return;
    // Leave room at the bottom for the hint line and the zoom buttons.
    const z = clampZoom(Math.min(1, box.clientWidth / width, (box.clientHeight - 40) / height));
    setView({ x: 0, y: 0, z });
  }

  useLayoutEffect(fit, [width, height]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Zoom to `z`, keeping the point (px, py) of the box where it is on screen. */
  function zoomAt(z: number, px: number, py: number) {
    setView((v) => {
      const nz = clampZoom(z);
      return { z: nz, x: px - ((px - v.x) * nz) / v.z, y: py - ((py - v.y) * nz) / v.z };
    });
  }
  const zoomCentre = (factor: number) => {
    const box = boxRef.current;
    zoomAt(view.z * factor, (box?.clientWidth ?? 0) / 2, (box?.clientHeight ?? 0) / 2);
  };

  // Wheel: scroll pans, Ctrl/⌘ + wheel (and trackpad pinch) zooms. Needs a non-passive listener to stop page scroll.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = box.getBoundingClientRect();
        setView((v) => {
          const nz = clampZoom(v.z * Math.exp(-e.deltaY * 0.002));
          const px = e.clientX - r.left;
          const py = e.clientY - r.top;
          return { z: nz, x: px - ((px - v.x) * nz) / v.z, y: py - ((py - v.y) * nz) / v.z };
        });
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [props.items.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as Element).closest("button")) return; // boxes and buttons stay clickable
    drag.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    setView((v) => ({ ...v, x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py }));
  }
  function onPointerUp() {
    drag.current = null;
    setDragging(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return; // keys on a focused box are the box's own
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP],
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      setView((v) => ({ ...v, x: v.x + move[0], y: v.y + move[1] }));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomCentre(1.2);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomCentre(1 / 1.2);
    } else if (e.key === "0") {
      e.preventDefault();
      fit();
    }
  }

  if (props.items.length === 0) {
    return <p className="muted map-empty">The map fills in as you ask questions.</p>;
  }

  return (
    <div className="map-wrap">
      <div
        ref={boxRef}
        className={dragging ? "map dragging" : "map"}
        role="region"
        aria-label="Chat map"
        aria-roledescription="movable map"
        aria-describedby="map-help"
        tabIndex={0}
        // The dotted paper moves and zooms with the map, so dragging feels like moving the page.
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${22 * view.z}px ${22 * view.z}px` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <div
          className="map-canvas"
          data-testid="map-canvas"
          style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}
        >
          <svg width={width} height={height} aria-hidden="true">
            {/* Pen-style arrowheads, like the margin arrows in the chat: next question (grey), branch (yellow). */}
            <defs>
              <marker id="map-arrow" className="map-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M1 1 L9 5 L1 9" />
              </marker>
              <marker id="map-arrow-branch" className="map-arrow branch" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M1 1 L9 5 L1 9" />
              </marker>
            </defs>
            {rows.slice(1).map((r, i) => (
              <path key={`q${i}`} className="map-line" markerEnd="url(#map-arrow)" d={`M ${QX + W / 2} ${rows[i]!.y + H} V ${r.y - 1}`} />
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
                    markerEnd="url(#map-arrow-branch)"
                    d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${BX - 1} ${y2}`}
                  />
                );
              }),
            )}
          </svg>
          {rows.map((r) => (
            <button
              key={r.item.question.id}
              type="button"
              className="node"
              style={{ left: QX, top: r.y, width: W, height: H }}
              onClick={() => props.onJump(r.item.question.id)}
              aria-label={`Question ${r.item.number}: ${r.item.question.content}`}
            >
              <small>
                Question {r.item.number}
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
                <small>Branch from “{shorten(b.anchor?.quote ?? "", 26)}”</small>
                <span>{shorten(b.title, 70)}</span>
              </button>
            )),
          )}
        </div>
      </div>
      <p id="map-help" className="map-help">
        Drag to move. Ctrl + wheel to zoom. Arrow keys and + / − work too.
      </p>
      <div className="map-tools" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" onClick={() => zoomCentre(1 / 1.2)} disabled={view.z <= MIN_ZOOM}>
          −
        </button>
        <output aria-label="Zoom level">{Math.round(view.z * 100)}%</output>
        <button type="button" aria-label="Zoom in" onClick={() => zoomCentre(1.2)} disabled={view.z >= MAX_ZOOM}>
          +
        </button>
        <button type="button" onClick={fit}>
          Fit
        </button>
      </div>
    </div>
  );
}
