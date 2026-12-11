import type { Message, Thread } from "@study-tree/contracts";

/** One main-chat question, its answer, and the branches that came from that answer. Feeds the tree and the map. */
export interface OutlineItem {
  question: Message;
  answer: Message | null;
  branches: Thread[];
}

export function buildOutline(messages: Message[], branches: Thread[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  const byAnswer = new Map<string, OutlineItem>();
  for (const m of messages) {
    if (m.role === "user") {
      items.push({ question: m, answer: null, branches: [] });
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

export function shorten(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}
