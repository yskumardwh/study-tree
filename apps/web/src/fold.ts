import type { Message } from "@study-tree/contracts";

/**
 * Long chats (11 Dec): older exchanges fold to one line once you have moved on, and any question can be folded by hand.
 * All but the last two questions are folded unless you opened them; any question you fold by hand stays folded.
 * Both are kept per chat in this browser. "Unfold all" opens everything; "Fold older" refolds the older ones.
 */
const KEY = (chatId: string) => `study-tree:unfolded:${chatId}`;
/** How many of the latest questions are open unless you fold them. */
export const KEEP_OPEN = 2;

export interface FoldState {
  /** Question or answer ids you opened (or went to). */
  open: Set<string>;
  /** Question ids you folded by hand. */
  closed: Set<string>;
}

const strings = (v: unknown) => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function readFold(chatId: string): FoldState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(chatId)) ?? "null");
    if (Array.isArray(v)) return { open: strings(v), closed: new Set() }; // the first version kept only what was opened
    return { open: strings(v?.open), closed: strings(v?.closed) };
  } catch {
    return { open: new Set(), closed: new Set() };
  }
}

export function saveFold(chatId: string, f: FoldState) {
  if (f.open.size === 0 && f.closed.size === 0) localStorage.removeItem(KEY(chatId));
  else localStorage.setItem(KEY(chatId), JSON.stringify({ open: [...f.open], closed: [...f.closed] }));
}

/** The answer right after a question, if there is one. */
export function answerOf(messages: Message[], questionId: string): Message | undefined {
  const i = messages.findIndex((m) => m.id === questionId);
  const next = messages[i + 1];
  return next?.role === "assistant" ? next : undefined;
}

/** The question ids that are folded now. Opening (a question or its answer) wins over folding. */
export function foldedQuestions(messages: Message[], f: FoldState): Set<string> {
  const questions = messages.filter((m) => m.role === "user");
  const folded = new Set<string>();
  questions.forEach((q, i) => {
    const a = answerOf(messages, q.id);
    if (f.open.has(q.id) || (a && f.open.has(a.id))) return;
    if (f.closed.has(q.id) || i < questions.length - KEEP_OPEN) folded.add(q.id);
  });
  return folded;
}

/** Markdown as one line of plain text: no code, tables, list marks or emphasis. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const SENTENCE = /^(.{20,}?[.!?])(\s|$)/;
const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 157).trimEnd()}…` : s);

/** The answer's first sentence, as plain text: what a folded line shows. Nothing is summarised. */
export function gistOf(markdown: string): string {
  const text = plainText(markdown);
  return clip(SENTENCE.exec(text)?.[1] ?? text);
}

/** The answer's first few sentences (the peek shows one that is not already shown above it). */
export function sentencesOf(markdown: string, max = 4): string[] {
  const out: string[] = [];
  let rest = plainText(markdown);
  while (rest && out.length < max) {
    const s = SENTENCE.exec(rest)?.[1] ?? rest;
    out.push(clip(s));
    rest = rest.slice(s.length).trim();
  }
  return out;
}
