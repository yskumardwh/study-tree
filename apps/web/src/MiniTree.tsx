import { useState, type KeyboardEvent } from "react";
import type { Thread } from "@study-tree/contracts";
import { branchName } from "./names.ts";
import type { OutlineItem } from "./outline.ts";

/**
 * Sidebar tree (12 Dec): a small drawing of the open chat's shape, above its question list.
 * Questions are dots on a line; side chats are twigs in their level colours; a ring marks where you are;
 * a ✓ marks a side chat that was brought back. Click a dot or twig to go there.
 */

/** Level colours that read on the dark sidebar (the same order as the side chat colours). */
const TWIG = ["#f5c84c", "#3cc2b1", "#97a9ec", "#d995c8", "#f0a64a"];
const MAX_TWIGS = 40;
const W = 236;
const PAD = 14;
const STEP = 17;
const MAX_GAP = 46;

interface Twig { thread: Thread; level: number; x0: number; y0: number; x: number; y: number }

export function MiniTree(props: {
  items: OutlineItem[];
  nested?: Map<string, Thread[]> | undefined;
  readingId: string | null;
  openBranchId: string | null;
  broughtIds?: Set<string> | undefined;
  onJump: (messageId: string) => void;
  onOpenBranch: (t: Thread) => void;
  onMap?: (() => void) | undefined;
}) {
  const [label, setLabel] = useState<string | null>(null);
  const clear = () => setLabel(null);
  const total = props.items.reduce((n, it) => n + it.branches.length, 0);
  if (total === 0) return null;

  const n = props.items.length;
  // How far right a question's twigs reach, so the last ones stay inside the card.
  const reachOf = (t: Thread, level: number, k: number): number =>
    9 + (level === 1 ? k * 7 : 0) + Math.max(0, ...(props.nested?.get(t.id) ?? []).map((c, j) => reachOf(c, level + 1, j)));
  const reach = Math.max(0, ...props.items.flatMap((it) => it.branches.map((b, k) => reachOf(b, 1, k))));
  // A short chat stays short: at most MAX_GAP between dots, from the left.
  const room = W - PAD * 2 - reach - 6;
  const gap = n > 1 ? Math.min(MAX_GAP, room / (n - 1)) : 0;
  const xOf = (i: number) => PAD + i * gap;

  // Twigs first, to know how tall the drawing must be.
  const twigs: Twig[] = [];
  let deepest = 1;
  const grow = (t: Thread, level: number, x0: number, y0: number, k: number) => {
    if (twigs.length >= MAX_TWIGS) return;
    deepest = Math.max(deepest, level);
    const x = x0 + 9 + (level === 1 ? k * 7 : 0);
    const y = y0 - STEP - (level === 1 ? k * 5 : 0);
    twigs.push({ thread: t, level, x0, y0, x, y });
    (props.nested?.get(t.id) ?? []).forEach((c, j) => grow(c, level + 1, x, y, j));
  };
  // Drawn upward from a base line at y = 0; shifted down once the height is known.
  props.items.forEach((it, i) => it.branches.forEach((b, k) => grow(b, 1, xOf(i), 0, k)));
  const top = Math.min(0, ...twigs.map((t) => t.y)) - 10;
  const H = -top + 14;
  const dy = -top;

  const here = props.openBranchId;
  // With nothing pointed at, the label says where you are.
  const hereTwig = here ? twigs.find((t) => t.thread.id === here) : undefined;
  const hereItem = props.items.find((it) => it.question.id === props.readingId);
  const hereText = hereTwig
    ? `You are in: ${branchName(hereTwig.thread)}`
    : hereItem ? `You are at question ${hereItem.number}` : "\u00a0";
  const key = (e: KeyboardEvent, go: () => void) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      go();
    }
  };

  return (
    <div className="mini-tree" data-testid="mini-tree">
      <div className="mt-head">
        <span>This chat</span>
        {props.onMap && <button type="button" onClick={props.onMap}>Open map</button>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`${n} ${n === 1 ? "question" : "questions"}, ${total} side ${total === 1 ? "chat" : "chats"}`}>
        {n > 1 && <line x1={xOf(0)} y1={dy} x2={xOf(n - 1)} y2={dy} className="mt-line" />}
        {twigs.map((t) => (
          <path
            key={`p-${t.thread.id}`}
            d={`M${t.x0} ${t.y0 + dy} C ${t.x0} ${(t.y0 + t.y) / 2 + dy}, ${t.x} ${(t.y0 + t.y) / 2 + dy}, ${t.x} ${t.y + dy}`}
            fill="none"
            stroke={TWIG[(t.level - 1) % TWIG.length]}
            strokeWidth={1.8}
          />
        ))}
        {props.items.map((it, i) => {
          const name = `Question ${it.number}: ${it.label}`;
          const on = !here && props.readingId === it.question.id;
          return (
            <g
              key={it.question.id}
              className="mt-node"
              role="button"
              tabIndex={0}
              aria-label={name}
              onClick={() => props.onJump(it.question.id)}
              onKeyDown={(e) => key(e, () => props.onJump(it.question.id))}
              onMouseEnter={() => setLabel(name)}
              onFocus={() => setLabel(name)}
              onMouseLeave={clear}
              onBlur={clear}
            >
              {on && <circle cx={xOf(i)} cy={dy} r={8} className="mt-ring" />}
              <circle cx={xOf(i)} cy={dy} r={n > 30 ? 3 : 4.5} className={on ? "mt-q here" : "mt-q"} />
            </g>
          );
        })}
        {twigs.map((t) => {
          const done = props.broughtIds?.has(t.thread.id) === true;
          const name = `${t.level === 1 ? "Side chat" : `Level ${t.level}`}: ${branchName(t.thread)}${done ? " (brought back)" : ""}`;
          const on = here === t.thread.id;
          return (
            <g
              key={t.thread.id}
              className="mt-node"
              role="button"
              tabIndex={0}
              aria-label={name}
              aria-current={on ? "true" : undefined}
              onClick={() => props.onOpenBranch(t.thread)}
              onKeyDown={(e) => key(e, () => props.onOpenBranch(t.thread))}
              onMouseEnter={() => setLabel(name)}
              onFocus={() => setLabel(name)}
              onMouseLeave={clear}
              onBlur={clear}
            >
              {on && <circle cx={t.x} cy={t.y + dy} r={7} className="mt-ring" />}
              <circle cx={t.x} cy={t.y + dy} r={3.6} fill={TWIG[(t.level - 1) % TWIG.length]} />
              {done && <text x={t.x + 5} y={t.y + dy + 4} className="mt-done">✓</text>}
            </g>
          );
        })}
      </svg>
      <p className="mt-label">
        {label ?? (twigs.length >= MAX_TWIGS ? "Open map to see all" : hereText)}
      </p>
    </div>
  );
}
