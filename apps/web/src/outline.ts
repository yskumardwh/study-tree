import { isSmallTalk, type Message, type Thread } from "@study-tree/contracts";
import { replyContext } from "./replies.ts";

/** One main-chat question, its answer, and the branches that came from that answer. Feeds the tree and the map. */
export interface OutlineItem {
  /** Position among all questions in the chat: the same number the chat shows in its margin. */
  number: number;
  question: Message;
  /** The question as shown: a reply like "yes" carries what it said yes to (fix 5, 11 Dec). */
  label: string;
  answer: Message | null;
  branches: Thread[];
  /**
   * Item 3 (UI pass 2): the answer's headings (only when it has 3 or more) and its branches,
   * in the order they appear in the answer. `index` is the heading's position among the answer's headings.
   */
  parts: OutlinePart[];
}

export type OutlinePart = { kind: "section"; text: string; index: number } | { kind: "branch"; thread: Thread };

const FENCE = /^\s*(```|~~~)/;

/** Headings of a markdown answer, with where they start; code blocks are skipped. */
export function headingsOf(markdown: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let inCode = false;
  let at = 0;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) inCode = !inCode;
    else if (!inCode) {
      const m = /^\s{0,3}#{1,4}\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) out.push({ text: m[1]!.replace(/[*_`]/g, "").trim(), at });
    }
    at += line.length + 1;
  }
  return out;
}

function partsOf(answer: Message | null, branches: Thread[]): OutlinePart[] {
  const heads = answer ? headingsOf(answer.content) : [];
  const sections = heads.length >= 3 ? heads : [];
  const placed: { at: number; part: OutlinePart }[] = sections.map((h, index) => ({
    at: h.at, part: { kind: "section", text: h.text, index },
  }));
  for (const b of branches) {
    const found = answer && b.anchor ? answer.content.indexOf(b.anchor.quote.split("\n")[0]!.slice(0, 40)) : -1;
    placed.push({ at: found >= 0 ? found : Number.MAX_SAFE_INTEGER, part: { kind: "branch", thread: b } });
  }
  return placed.sort((a, b) => a.at - b.at).map((p) => p.part);
}

export function buildOutline(messages: Message[], branches: Thread[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  const byAnswer = new Map<string, OutlineItem>();
  for (const m of messages) {
    if (m.role === "user") {
      const ctx = replyContext(messages, m.id);
      items.push({ number: items.length + 1, question: m, label: ctx ? `${m.content} → ${ctx}` : m.content, answer: null, branches: [], parts: [] });
    } else {
      const last = items.at(-1);
      if (last && !last.answer) {
        last.answer = m;
        byAnswer.set(m.id, last);
      }
    }
  }
  for (const b of branches) {
    const owner = b.anchor ? byAnswer.get(b.anchor.messageId) : undefined;
    owner?.branches.push(b);
  }
  for (const it of items) it.parts = partsOf(it.answer, it.branches);
  return items;
}

/**
 * Items 3 (UX review 10 Dec): the tree and the map list real questions only.
 * Greetings and one-word replies leave them, and so does an old question that never got an answer;
 * anything with a branch stays, and so does the latest question.
 */
export function visibleOutline(items: OutlineItem[]): OutlineItem[] {
  return items.filter(
    (it, i) =>
      it.branches.length > 0 ||
      ((!isSmallTalk(it.question.content) || it.label !== it.question.content) && (it.answer !== null || i === items.length - 1)),
  );
}

export function shorten(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}
