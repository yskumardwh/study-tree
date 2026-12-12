import { MAX_BRANCH_DEPTH, type Thread } from "@study-tree/contracts";

/**
 * Nested side chats (12 Dec): a side chat can have side chats of its own, up to MAX_BRANCH_DEPTH levels.
 * `branches` is every side chat of the open chat (all levels); the main chat is not in it.
 */

/** The side chats from level 1 down to `t` (t last). */
export function trailOf(t: Thread, branches: Thread[]): Thread[] {
  const byId = new Map(branches.map((b) => [b.id, b]));
  const out: Thread[] = [t];
  let up = t.parentThreadId ? byId.get(t.parentThreadId) : undefined;
  while (up && out.length <= MAX_BRANCH_DEPTH) {
    out.unshift(up);
    up = up.parentThreadId ? byId.get(up.parentThreadId) : undefined;
  }
  return out;
}

/** 1 for a side chat of the main chat, 2 for a side chat inside it, and so on. */
export function levelOf(t: Thread, branches: Thread[]): number {
  return trailOf(t, branches).length;
}

/** Side chats made inside each side chat, by the parent's id. */
export function childMap(branches: Thread[]): Map<string, Thread[]> {
  const ids = new Set(branches.map((b) => b.id));
  const map = new Map<string, Thread[]>();
  for (const b of branches) {
    if (!b.parentThreadId || !ids.has(b.parentThreadId)) continue;
    map.set(b.parentThreadId, [...(map.get(b.parentThreadId) ?? []), b]);
  }
  return map;
}

/** Every side chat inside `id`, at any depth. */
export function descendantIds(id: string, branches: Thread[]): Set<string> {
  const kids = childMap(branches);
  const out = new Set<string>();
  const walk = (at: string) => {
    for (const k of kids.get(at) ?? []) {
      if (out.has(k.id)) continue;
      out.add(k.id);
      walk(k.id);
    }
  };
  walk(id);
  return out;
}

/** Only the side chats made from the main chat. */
export function topLevel(branches: Thread[]): Thread[] {
  const ids = new Set(branches.map((b) => b.id));
  return branches.filter((b) => !b.parentThreadId || !ids.has(b.parentThreadId));
}

/** CSS custom property for a level's colour (1 green, 2 teal, 3 blue, 4 plum, 5 amber). */
export const levelColour = (level: number) => `var(--l${Math.min(Math.max(level, 1), MAX_BRANCH_DEPTH)})`;
