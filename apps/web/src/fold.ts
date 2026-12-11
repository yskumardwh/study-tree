import type { Message } from "@study-tree/contracts";

/**
 * Long chats 1a (11 Dec): older exchanges fold to one line once you have moved on.
 * All but the last two questions are folded, unless you unfolded them (or went to them from the outline, map,
 * search, revision page or a branch). What you unfolded is kept per chat in this browser until "Fold older".
 */
const KEY = (chatId: string) => `study-tree:unfolded:${chatId}`;
/** How many of the latest questions always stay open. */
export const KEEP_OPEN = 2;

export function readUnfolded(chatId: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(chatId)) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveUnfolded(chatId: string, ids: Set<string>) {
  if (ids.size === 0) localStorage.removeItem(KEY(chatId));
  else localStorage.setItem(KEY(chatId), JSON.stringify([...ids]));
}

/** The question ids that are folded now. A question counts as unfolded if its id or its answer's id was opened. */
export function foldedQuestions(messages: Message[], unfolded: Set<string>): Set<string> {
  const questions = messages.filter((m) => m.role === "user");
  const folded = new Set<string>();
  questions.forEach((q, i) => {
    if (i >= questions.length - KEEP_OPEN) return;
    const next = messages[messages.indexOf(q) + 1];
    const answerId = next?.role === "assistant" ? next.id : null;
    if (!unfolded.has(q.id) && !(answerId && unfolded.has(answerId))) folded.add(q.id);
  });
  return folded;
}

/** The answer's first sentence, as plain text: what a folded line shows. Nothing is summarised. */
export function gistOf(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const sentence = /^(.{20,}?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return sentence.length > 160 ? `${sentence.slice(0, 157).trimEnd()}…` : sentence;
}
