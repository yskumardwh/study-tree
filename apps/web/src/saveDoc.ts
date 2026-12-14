import { branchName, type ConversationDetail, type KeyPoints, type Message, type Note, type Thread } from "@study-tree/contracts";
import { api } from "./api.ts";

/**
 * Save as PDF, Word or Markdown (13 Dec). A note, a whole chat or a topic becomes one simple list of parts;
 * the three writers (Markdown here, Word in saveWord.ts, PDF through the print window) all start from it.
 * Nothing is sent anywhere: files are made in the browser.
 */
export type Part =
  | { kind: "h"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  /** A question you asked. */
  | { kind: "ask"; text: string }
  /** An answer, as Markdown (drawn like on screen for PDF and Word). */
  | { kind: "answer"; text: string }
  /** A note of yours, or one brought back from a side chat. */
  | { kind: "note"; label: string; quote: string | null; body: string }
  /** "What I learned". */
  | { kind: "learned"; note: KeyPoints; quote: string | null }
  | { kind: "p"; text: string };

export interface SaveDoc {
  title: string;
  /** One line under the title: where it came from. */
  sub: string;
  parts: Part[];
}

const clamp = (n: number) => Math.min(6, Math.max(1, n)) as 1 | 2 | 3 | 4 | 5 | 6;
const oneLine = (s: string, max = 140) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** One side chat's note. */
export function noteDoc(thread: Thread, note: KeyPoints, chatTitle: string | null): SaveDoc {
  return {
    title: `What I learned: ${branchName(thread)}`,
    sub: [chatTitle, thread.topic ? `Topic: ${thread.topic}` : null].filter(Boolean).join(" · "),
    parts: [{ kind: "learned", note, quote: thread.anchor?.quote ?? null }],
  };
}

/** A whole chat: the questions, the answers shown, your notes, and each side chat under the answer it came from. */
export async function chatDoc(conversationId: string): Promise<SaveDoc> {
  const d: ConversationDetail = await api.getConversation(conversationId);
  const sides = await Promise.all(d.branches.map((b) => api.getThread(b.id)));
  const byId = new Map(sides.map((s) => [s.thread.id, s]));
  const notesOn = (m: Message) => d.notes.filter((n) => n.messageId === m.id);
  const sidesOn = (threadId: string, m: Message) =>
    d.branches.filter((b) => b.anchor?.messageId === m.id && (b.parentThreadId ?? d.mainThread.id) === threadId);

  const parts: Part[] = [];
  const note = (n: Note): Part => n.kind === "brought"
    ? { kind: "note", label: `Brought back from a side chat${n.branchThreadId && byId.get(n.branchThreadId) ? `: ${branchName(byId.get(n.branchThreadId)!.thread)}` : ""}`, quote: null, body: n.body }
    : { kind: "note", label: "Your note", quote: n.quote, body: n.body };

  function thread(threadId: string, messages: Message[], level: number) {
    for (const m of messages) {
      if (m.role === "user") {
        parts.push(level === 2 ? { kind: "h", level: 2, text: oneLine(m.content) } : { kind: "ask", text: m.content });
        continue;
      }
      if (m.status !== "complete" && !m.content.trim()) continue;
      parts.push({ kind: "answer", text: m.content });
      for (const n of notesOn(m)) parts.push(note(n));
      for (const b of sidesOn(threadId, m)) {
        const s = byId.get(b.id);
        if (!s || s.messages.length === 0) continue;
        parts.push({ kind: "h", level: clamp(level + 1), text: `Side chat: ${branchName(b)}` });
        if (b.anchor?.quote) parts.push({ kind: "p", text: `Highlighted: “${oneLine(b.anchor.quote, 300)}”` });
        thread(b.id, s.messages, level + 1);
        if (s.keyPoints) parts.push({ kind: "learned", note: s.keyPoints, quote: null });
      }
    }
  }
  thread(d.mainThread.id, d.messages, 2);
  const day = new Date(d.conversation.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return {
    title: d.conversation.title,
    sub: [d.conversation.topic ? `Topic: ${d.conversation.topic}` : null, `Started ${day}`].filter(Boolean).join(" · "),
    parts,
  };
}

/** A topic's revision sheet: every note in it, one after another. */
export function topicDoc(topic: string, sides: { thread: Thread; keyPoints: KeyPoints | null; chatTitle: string | null }[]): SaveDoc {
  const parts: Part[] = [];
  for (const s of sides) {
    if (!s.keyPoints) continue;
    parts.push({ kind: "h", level: 2, text: branchName(s.thread) });
    if (s.chatTitle) parts.push({ kind: "p", text: `From: ${s.chatTitle}` });
    parts.push({ kind: "learned", note: s.keyPoints, quote: s.thread.anchor?.quote ?? null });
  }
  return { title: `Revision sheet: ${topic}`, sub: `${parts.filter((p) => p.kind === "learned").length} notes`, parts };
}

/** The note's headings as Markdown lines (also used by the Word writer for plain text). */
export function learnedLines(n: KeyPoints, quote: string | null): { heading: string; items: string[]; code?: boolean; text?: boolean }[] {
  const out: { heading: string; items: string[]; code?: boolean; text?: boolean }[] = [];
  if (n.gist) out.push({ heading: "Gist", items: [n.gist], text: true });
  if (n.points.length) out.push({ heading: "Key points", items: n.points });
  if (n.exact.length) out.push({ heading: "Exact", items: n.exact, code: true });
  if (n.open.length) out.push({ heading: "Still open", items: n.open });
  const refs = [...(quote ? [`Highlighted: “${oneLine(quote, 160)}”`] : []), ...n.from.map((f) => `Side chat: ${f.title}`)];
  if (refs.length) out.push({ heading: "Refs", items: refs });
  return out;
}

export function toMarkdown(doc: SaveDoc): string {
  const out: string[] = [`# ${doc.title}`];
  if (doc.sub) out.push(`*${doc.sub}*`);
  for (const p of doc.parts) {
    switch (p.kind) {
      case "h": out.push(`${"#".repeat(p.level)} ${p.text}`); break;
      case "ask": out.push(`**You asked:** ${p.text.trim()}`); break;
      case "answer": out.push(p.text.trim()); break;
      case "p": out.push(p.text); break;
      case "note":
        out.push([`> **${p.label}**${p.quote ? ` on “${oneLine(p.quote, 120)}”` : ""}`, ...p.body.trim().split("\n").map((l) => `> ${l}`)].join("\n"));
        break;
      case "learned": {
        const lines = [`**What I learned**`];
        for (const s of learnedLines(p.note, p.quote)) {
          lines.push("", `*${s.heading}*`);
          if (s.text) lines.push(s.items.join(" "));
          else lines.push(...s.items.map((i) => (s.code ? `- \`${i.replace(/`/g, "'")}\`` : `- ${i}`)));
        }
        out.push(lines.join("\n"));
        break;
      }
    }
  }
  out.push(`---\n*Saved from Study tree, ${new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}*`);
  return `${out.join("\n\n")}\n`;
}

/** A safe file name from a title. */
export function fileName(title: string, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Study tree";
  return `${base}.${ext}`;
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
