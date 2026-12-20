import { branchName, type Conversation, type Message, type Note, type Thread, type TopicMapOut } from "@study-tree/contracts";
import type { Store } from "./store.ts";

/**
 * Readable export (13 Dec): every chat as one Markdown file you can read without the app.
 * Side chats come right after the answer they started from (side chats inside them after theirs);
 * your notes and brought-back notes sit under the answer they belong to. Only the version you show of each answer.
 */
export async function chatsAsMarkdown(store: Store): Promise<{ name: string; text: string }[]> {
  const out: { name: string; text: string }[] = [];
  let i = 0;
  for (const chat of await store.listConversations()) {
    const lines = await chatLines(store, chat, 1);
    if (!lines) continue;
    i += 1;
    out.push({ name: `${String(i).padStart(2, "0")} ${fileSafe(chat.title)}.md`, text: tidy(lines) });
  }
  return out;
}

/**
 * R6 step 5 (20 Dec 2026): one syllabus topic's notes as one Markdown file (the founder's answer to Q2: one document
 * per topic): its chats, oldest first, with the student's notes under the answers, then its revision cards (the
 * green links of Connect the ideas).
 */
export async function topicAsMarkdown(store: Store, topic: { id: string; title: string; subjectName: string }, map: TopicMapOut | null): Promise<{ name: string; text: string }> {
  const chats = (await store.listConversations()).filter((c) => c.topicId === topic.id).reverse();
  const lines: string[] = [`# ${topic.title}`, "", `*${topic.subjectName}. Notes from study tree, ${new Date().toDateString()}.*`, ""];
  if (!chats.length) lines.push("No chats on this topic yet.", "");
  for (const chat of chats) {
    const own = await chatLines(store, chat, 2);
    if (own) lines.push(...own);
  }
  const cards = (map?.links ?? []).filter((l) => l.card);
  if (cards.length) {
    lines.push("## Revision cards", "");
    for (const l of cards) lines.push(`**Q:** ${l.card!.question}`, "", `**A:** ${l.card!.answer}${l.page ? ` (${l.page.label})` : ""}`, "");
  }
  return { name: `${fileSafe(`${topic.subjectName} - ${topic.title}`)}.md`, text: tidy(lines) };
}

/** Headings in an answer moved down so the highest is one level below `level` (at most 6); code blocks untouched. */
export function headingsBelow(text: string, level: number): string {
  const lines = text.split("\n");
  let fence = false;
  const levels: number[] = [];
  const isHeading = lines.map((l) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6}) /.exec(l);
    if (m) levels.push(m[1]!.length);
    return Boolean(m);
  });
  if (!levels.length) return text;
  const shift = Math.max(0, level + 1 - Math.min(...levels));
  return lines.map((l, i) => (isHeading[i] ? l.replace(/^(#{1,6})/, (h) => "#".repeat(Math.min(6, h.length + shift))) : l)).join("\n");
}

const tidy = (lines: string[]) => lines.join("\n").replace(/\n{3,}/g, "\n\n");

/** One chat's lines; top is the heading level of its title (1 in the full export, 2 inside a topic's file). */
async function chatLines(store: Store, chat: Conversation, top: number): Promise<string[] | null> {
  {
    const detail = await store.getConversation(chat.id);
    if (!detail) return null;
    const branches = await store.listBranches(chat.id);
    const notes = await store.listNotes(chat.id);
    const byAnchor = new Map<string, Thread[]>();
    for (const b of branches) {
      const at = b.anchor?.messageId;
      if (at) byAnchor.set(at, [...(byAnchor.get(at) ?? []), b]);
    }
    const notesOn = new Map<string, Note[]>();
    for (const n of notes) notesOn.set(n.messageId, [...(notesOn.get(n.messageId) ?? []), n]);

    const lines: string[] = [`${"#".repeat(top)} ${chat.emoji ? `${chat.emoji} ` : ""}${chat.title}`, ""];
    lines.push(`*Started ${new Date(chat.createdAt).toDateString()}; ${chat.questionCount} questions.*`, "");

    const thread = async (messages: Message[], depth: number, numbered: boolean) => {
      let n = 0;
      for (const m of messages) {
        if (m.role === "user") {
          n += 1;
          const level = "#".repeat(Math.min(6, depth + 1));
          lines.push(`${level} ${numbered ? `${n}. ` : "Q: "}${oneLine(m.content)}`, "");
          continue;
        }
        if (m.version) lines.push(`*Answer, version ${m.version.n} of ${m.version.of}*`, "");
        // In a topic's file the answer's own headings go below its question's, so they don't read as new chats.
        lines.push(top > 1 ? headingsBelow(m.content.trim(), depth + 1) : m.content.trim(), "");
        for (const note of notesOn.get(m.id) ?? []) {
          const label = note.kind === "brought" ? "Brought back from a side chat" : "Your note";
          lines.push(`> **${label}** on “${oneLine(note.quote)}”: ${note.body.replace(/\n/g, " ")}`, "");
        }
        for (const b of byAnchor.get(m.id) ?? []) {
          const own = await store.listMessages(b.id);
          if (own.length === 0) continue;
          const level = "#".repeat(Math.min(6, depth + 2));
          lines.push(`${level} Side chat: ${branchName(b)}`, "");
          if (b.anchor) lines.push(`> From the words: “${oneLine(b.anchor.quote)}”`, "");
          await thread(own, Math.min(5, depth + 2), false);
        }
      }
    };
    await thread(await store.listMessages(detail.mainThread.id), top, true);
    return lines;
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** Windows-safe file names. */
const fileSafe = (s: string) => oneLine(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/[. ]+$/, "").slice(0, 60) || "Chat";
