/**
 * Where you were reading, per chat (UI pass 2, 8a and 8d: step 4's resume card and "you are here").
 * Kept in this browser only: it is about this screen, not about the notes.
 */
export interface Place {
  conversationId: string;
  /** The main-chat question at the top of the screen when you last read. */
  messageId: string | null;
  /** The branch that was open, if any. */
  branchId: string | null;
  branchTitle: string | null;
  /** ms since 1970 */
  at: number;
}

const KEY = "study-tree:places";

export function readPlaces(): Record<string, Place> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" ? (raw as Record<string, Place>) : {};
  } catch {
    return {};
  }
}

export function savePlace(place: Place): Record<string, Place> {
  const all = { ...readPlaces(), [place.conversationId]: place };
  localStorage.setItem(KEY, JSON.stringify(all));
  return all;
}

/** "just now", "5 min ago", "2 h ago", "3 days ago". */
export function ago(at: number, now = Date.now()): string {
  const min = Math.round((now - at) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}
