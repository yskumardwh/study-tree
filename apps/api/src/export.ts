import { branchName, type Message, type Note, type Thread } from "@study-tree/contracts";
import type { Store } from "./store.ts";

/**
 * Readable export (13 Dec): every chat as one Markdown file you can read without the app.
 * Side chats come right after the answer they started from (side chats inside them after theirs);
 * your notes and brought-back notes sit under the answer they belong to. Only the version you show of each answer.
 */
export async function chatsAsMarkdown(store: Store): Promise<{ name: string; text: string }[]> {
  const chats = await store.listConversations();
  const out: { name: string; text: string }[] = [];
  let i = 0;
  for (const chat of chats) {
    const detail = await store.getConversation(chat.id);
    if (!detail) continue;
    const branches = await store.listBranches(chat.id);
    const notes = await store.listNotes(chat.id);
    const byAnchor = new Map<string, Thread[]>();
    for (const b of branches) {
      const at = b.anchor?.messageId;
      if (at) byAnchor.set(at, [...(byAnchor.get(at) ?? []), b]);
    }
    const notesOn = new Map<string, Note[]>();
    for (const n of notes) notesOn.set(n.messageId, [...(notesOn.get(n.messageId) ?? []), n]);

    const lines: string[] = [`# ${chat.emoji ? `${chat.emoji} ` : ""}${chat.title}`, ""];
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
        lines.push(m.content.trim(), "");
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
    await thread(await store.listMessages(detail.mainThread.id), 1, true);

    i += 1;
    out.push({ name: `${String(i).padStart(2, "0")} ${fileSafe(chat.title)}.md`, text: lines.join("\n").replace(/\n{3,}/g, "\n\n") });
  }
  return out;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** Windows-safe file names. */
const fileSafe = (s: string) => oneLine(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/[. ]+$/, "").slice(0, 60) || "Chat";
