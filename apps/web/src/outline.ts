import { isSmallTalk, type Message, type Thread } from "@study-tree/contracts";

/** One main-chat question, its answer, and the branches that came from that answer. Feeds the tree and the map. */
export interface OutlineItem {
  /** Position among all questions in the chat: the same number the chat shows in its margin. */
  number: number;
  question: Message;
  answer: Message | null;
  branches: Thread[];
}

export function buildOutline(messages: Message[], branches: Thread[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  const byAnswer = new Map<string, OutlineItem>();
  for (const m of messages) {
    if (m.role === "user") {
      items.push({ number: items.length + 1, question: m, answer: null, branches: [] });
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
      it.branches.length > 0 || (!isSmallTalk(it.question.content) && (it.answer !== null || i === items.length - 1)),
  );
}

export function shorten(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}
