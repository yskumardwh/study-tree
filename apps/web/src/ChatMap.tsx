import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { branchName } from "./names.ts";
import type { Thread } from "@study-tree/contracts";
import { shorten, type OutlineItem } from "./outline.ts";
import { Icon } from "./Icon.tsx";
import { levelColour } from "./nesting.ts";

/**
 * Map view (proposal 10 Dec, 2b): the main chat runs down the left, branches hang off to the right
 * from the answer they came from. Branches are one level deep in v0, so the layout is simple arithmetic.
 * The map pans and zooms like a canvas: drag the background, wheel to scroll, Ctrl+wheel or the buttons to zoom,
 * arrow keys and + / − when the map has focus.
 * 11 Dec: cards can be dragged to a new place (Alt + arrows on a focused card). Positions are kept per chat in this
 * browser; new cards still go in the automatic layout, and "Tidy up" puts every card back.
 */
const MAP_MOVED = "study-tree:map-moved";
const W = 250; // node width
const H = 78; // node height (label + two lines of text)
const GAP = 22; // space between rows
const QX = 32; // question column
const BX = QX + W + 90; // branch column
const TOP = 28;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2;
const PAN_STEP = 60;
const NUDGE = 16;
const DRAG_START = 4; // px of movement before a press on a card becomes a drag (less is a click)

type Pos = { x: number; y: number };
type Layout = Record<string, Pos>;
const layoutKey = (chatId: string) => `study-tree:map-layout:${chatId}`;
function readLayout(chatId: string): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(layoutKey(chatId)) ?? "{}") as unknown;
    return raw && typeof raw === "object" ? (raw as Layout) : {};
  } catch {
    return {};
  }
}

/** A line from card a to card b, leaving and entering on the sides that face each other. */
function link(a: Pos, b: Pos): string {
  const ax = a.x + W / 2, ay = a.y + H / 2, bx = b.x + W / 2, by = b.y + H / 2;
  const dx = bx - ax, dy = by - ay;
  if (Math.abs(dy) * W > Math.abs(dx) * H) {
    // Above or below: bottom edge to top edge (or the other way).
    const s = Math.sign(dy) || 1;
    const y1 = ay + (s * H) / 2, y2 = by - (s * H) / 2 - s;
    const bend = Math.max(18, Math.abs(y2 - y1) / 2);
    return `M ${ax} ${y1} C ${ax} ${y1 + s * bend}, ${bx} ${y2 - s * bend}, ${bx} ${y2}`;
  }
  const s = Math.sign(dx) || 1;
  const x1 = ax + (s * W) / 2, x2 = bx - (s * W) / 2 - s;
  const bend = Math.max(24, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${ay} C ${x1 + s * bend} ${ay}, ${x2 - s * bend} ${by}, ${x2} ${by}`;
}

interface View {
  x: number;
  y: number;
  z: number;
}

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

export function ChatMap(props: {
  /** The chat this map shows: card positions are kept per chat. */
  chatId: string;
  items: OutlineItem[];
  openBranchId: string | null;
  onJump: (messageId: string) => void;
  onOpenBranch: (thread: Thread) => void;
  /** Nested side chats (12 Dec): side chats inside each side chat; their cards hang off their parent's card. */
  nested?: Map<string, Thread[]> | undefined;
}) {
  // Each question's side chats, with the ones inside them right after their parent (one card per row).
  type Leaf = { b: Thread; level: number; parent: string };
  const leavesOf = (item: OutlineItem): Leaf[] => {
    const out: Leaf[] = [];
    const walk = (b: Thread, level: number, parent: string) => {
      out.push({ b, level, parent });
      if (level < 5) for (const k of props.nested?.get(b.id) ?? []) walk(k, level + 1, b.id);
    };
    for (const b of item.branches) walk(b, 1, item.question.id);
    return out;
  };
  const rows: { item: OutlineItem; y: number; branchYs: number[]; leaves: Leaf[] }[] = [];
  let y = TOP;
  for (const item of props.items) {
    const leaves = leavesOf(item);
    const branchYs = leaves.map((_, i) => y + i * (H + GAP));
    rows.push({ item, y, branchYs, leaves });
    y += Math.max(1, leaves.length) * (H + GAP);
  }
  const [layout, setLayout] = useState<Layout>(() => readLayout(props.chatId));
  useEffect(() => setLayout(readLayout(props.chatId)), [props.chatId]);
  const saveLayout = (next: Layout) => {
    setLayout(next);
    if (Object.keys(next).length) localStorage.setItem(layoutKey(props.chatId), JSON.stringify(next));
    else localStorage.removeItem(layoutKey(props.chatId));
  };
  const auto: Layout = {};
  for (const r of rows) {
    auto[r.item.question.id] = { x: QX, y: r.y };
    r.leaves.forEach((l, i) => (auto[l.b.id] = { x: BX + (l.level - 1) * (W + 60), y: r.branchYs[i]! }));
  }
  const posOf = (id: string): Pos => layout[id] ?? auto[id]!;
  const ids = Object.keys(auto);
  const moved = ids.some((id) => layout[id]);
  // Design review 4.4: the help line shows until you first move a card (remembered); screen readers keep it.
  const [knowsMap, setKnowsMap] = useState(() => localStorage.getItem(MAP_MOVED) === "1");
  useEffect(() => {
    if (moved && !knowsMap) {
      localStorage.setItem(MAP_MOVED, "1");
      setKnowsMap(true);
    }
  }, [moved, knowsMap]);
  const height = Math.max(200, ...ids.map((id) => posOf(id).y + H + 30));
  const width = Math.max(BX + W + 40, ...ids.map((id) => posOf(id).x + W + 40));

  const boxRef = useRef<HTMLDivElement | null>(null);
  // A press on a card: becomes a drag after DRAG_START px; a drag never counts as a click.
  const cardDrag = useRef<{ id: string; px: number; py: number; from: Pos; moving: boolean } | null>(null);
  const swallowClick = useRef(false);
  const [movingId, setMovingId] = useState<string | null>(null);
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

  // Fit when the chat or its cards change, not while a card is dragged out past the edge.
  useLayoutEffect(fit, [props.chatId, ids.length]); // eslint-disable-line react-hooks/exhaustive-deps

  function cardDown(e: PointerEvent<HTMLButtonElement>, id: string) {
    if (e.button !== 0) return;
    cardDrag.current = { id, px: e.clientX, py: e.clientY, from: posOf(id), moving: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function cardMove(e: PointerEvent<HTMLButtonElement>) {
    const d = cardDrag.current;
    if (!d) return;
    const dx = e.clientX - d.px, dy = e.clientY - d.py;
    if (!d.moving && Math.hypot(dx, dy) < DRAG_START) return;
    if (!d.moving) {
      d.moving = true;
      setMovingId(d.id);
    }
    setLayout((l) => ({ ...l, [d.id]: { x: Math.round(d.from.x + dx / view.z), y: Math.round(d.from.y + dy / view.z) } }));
  }
  function cardUp() {
    const d = cardDrag.current;
    cardDrag.current = null;
    if (!d?.moving) return;
    swallowClick.current = true;
    setMovingId(null);
    setLayout((l) => {
      localStorage.setItem(layoutKey(props.chatId), JSON.stringify(l));
      return l;
    });
  }
  /** Click handler for a card that ignores the click ending a drag. */
  const onCard = (open: () => void) => () => {
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    open();
  };
  function cardKey(e: KeyboardEvent<HTMLButtonElement>, id: string) {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE],
    };
    const move = moves[e.key];
    if (!e.altKey || !move) return;
    e.preventDefault();
    const p = posOf(id);
    saveLayout({ ...layout, [id]: { x: p.x + move[0], y: p.y + move[1] } });
  }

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
            {/* Solid notched arrowheads: grey to the next question, yellow to a branch. */}
            <defs>
              <marker id="map-arrow" className="map-arrow" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M1 1.5 L11 6 L1 10.5 L3.6 6 Z" />
              </marker>
              <marker id="map-arrow-branch" className="map-arrow branch" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="13" markerHeight="13" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M1 1.5 L11 6 L1 10.5 L3.6 6 Z" />
              </marker>
            </defs>
            {rows.slice(1).map((r, i) => (
              <path key={`q${i}`} className="map-line" markerEnd="url(#map-arrow)" d={link(posOf(rows[i]!.item.question.id), posOf(r.item.question.id))} />
            ))}
            {rows.flatMap((r) =>
              r.leaves.map(({ b, parent, level }) => (
                <path key={b.id} className="map-line branch" data-level={level} markerEnd="url(#map-arrow-branch)" d={link(posOf(parent), posOf(b.id))} />
              )),
            )}
          </svg>
          {rows.map((r) => (
            <button
              key={r.item.question.id}
              type="button"
              className={movingId === r.item.question.id ? "node moving" : "node"}
              style={{ left: posOf(r.item.question.id).x, top: posOf(r.item.question.id).y, width: W, height: H }}
              onPointerDown={(e) => cardDown(e, r.item.question.id)}
              onPointerMove={cardMove}
              onPointerUp={cardUp}
              onPointerCancel={cardUp}
              onKeyDown={(e) => cardKey(e, r.item.question.id)}
              onClick={onCard(() => props.onJump(r.item.question.id))}
              aria-label={`Question ${r.item.number}: ${r.item.label}`}
            >
              <small>
                Question {r.item.number}
                {!r.item.answer && <span className="node-tag">no answer</span>}
              </small>
              <span>{shorten(r.item.label, 70)}</span>
            </button>
          ))}
          {rows.flatMap((r) =>
            r.leaves.map(({ b, level }) => (
              <button
                key={b.id}
                type="button"
                data-level={level}
                className={["node br", level > 1 && "nested", b.id === props.openBranchId && "here", movingId === b.id && "moving"].filter(Boolean).join(" ")}
                style={{ left: posOf(b.id).x, top: posOf(b.id).y, width: W, height: H, "--lc": levelColour(level) } as CSSProperties}
                onPointerDown={(e) => cardDown(e, b.id)}
                onPointerMove={cardMove}
                onPointerUp={cardUp}
                onPointerCancel={cardUp}
                onKeyDown={(e) => cardKey(e, b.id)}
                onClick={onCard(() => props.onOpenBranch(b))}
                aria-label={`Branch: ${branchName(b)}`}
                aria-current={b.id === props.openBranchId ? "true" : undefined}
              >
                <small>{level > 1 ? `Level ${level}, from` : "Branch from"} “{shorten(b.anchor?.quote ?? "", 26)}”</small>
                <span>{shorten(branchName(b), 70)}</span>
              </button>
            )),
          )}
        </div>
      </div>
      <p id="map-help" className={knowsMap ? "map-help sr-only" : "map-help"}>
        Drag a card to move it, or the background to look around. Ctrl + wheel to zoom. Alt + arrows move a focused card.
      </p>
      <div className="map-tools" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" onClick={() => zoomCentre(1 / 1.2)} disabled={view.z <= MIN_ZOOM}>
          <Icon name="minus" />
        </button>
        <output aria-label="Zoom level">{Math.round(view.z * 100)}%</output>
        <button type="button" aria-label="Zoom in" onClick={() => zoomCentre(1.2)} disabled={view.z >= MAX_ZOOM}>
          <Icon name="plus" />
        </button>
        <button type="button" onClick={fit}>
          Fit
        </button>
        <button type="button" onClick={() => saveLayout({})} disabled={!moved} title="Put every card back in its place">
          Tidy up
        </button>
      </div>
    </div>
  );
}
