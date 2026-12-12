import { branchName, DRAW_IT_QUESTION, type Conversation, type Message, type RevisionItem, type ThreadDetail } from "@study-tree/contracts";
import { gistOf, plainText, sentencesOf } from "./fold.ts";
import { buildOutline, visibleOutline } from "./outline.ts";
import { replyContext } from "./replies.ts";

/**
 * E, study cards (11 Dec): a chat (or a Revision topic) as a row of cards to revise from.
 * A cover, one card per question, each branch right after its question, and a last "What I learned" card.
 * Nothing is summarised by Claude: a card shows your key points, or else the answer's own list or first sentences.
 */

export type CardKind = "cover" | "question" | "branch" | "learned";

export interface StudyCard {
  id: string;
  kind: CardKind;
  title: string;
  /** The question's number in the chat (question cards). */
  number?: number;
  /** The small line above the title: "Question", "Branch from question 4". */
  label: string;
  /** For a "yes": what it said yes to was used as the title. */
  context?: string;
  /** For a branch: the words it came from. */
  quote?: string;
  /** Paragraphs shown first. */
  lead: string[];
  points: string[];
  numbered: boolean;
  /** Mermaid code, when the answer drew a diagram. */
  diagram?: string;
  /** The whole answer (or the branch's talk), for "Full answer". */
  full?: string;
  /** Where the card's words came from. */
  source: string;
  tags: string[];
  /** Question cards: how many branches hang off the answer. */
  branchCount?: number;
  /** Branch cards: the index of their question card (for the tree at the bottom). */
  parent?: number;
}

export interface Deck {
  /** Where your progress is kept: the chat's id, or "topic:" and the topic. */
  key: string;
  title: string;
  emoji: string | null;
  cards: StudyCard[];
}

/** Study cards v2: how you marked each card, and where you stopped. Kept in this browser. */
export type Mark = "knew" | "notyet";
export interface Progress {
  /** The card you were on (its id), or null at the start. */
  at: string | null;
  marks: Record<string, Mark>;
}

const PROGRESS = (key: string) => `study-tree:cards:${key}`;

export function readProgress(key: string): Progress {
  try {
    const v = JSON.parse(localStorage.getItem(PROGRESS(key)) ?? "null") as Partial<Progress> | null;
    const marks: Record<string, Mark> = {};
    for (const [id, m] of Object.entries(v?.marks ?? {})) if (m === "knew" || m === "notyet") marks[id] = m;
    return { at: typeof v?.at === "string" ? v.at : null, marks };
  } catch {
    return { at: null, marks: {} };
  }
}

export function saveProgress(key: string, p: Progress) {
  if (p.at === null && Object.keys(p.marks).length === 0) localStorage.removeItem(PROGRESS(key));
  else localStorage.setItem(PROGRESS(key), JSON.stringify(p));
}

/** About half a minute a card. */
export const minutesFor = (cards: number) => Math.max(1, Math.round(cards / 2));

const FENCE = /^\s*(```|~~~)/;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The answer's first list (3 items or more), as plain text. */
export function listOf(markdown: string, max = 6): { items: string[]; numbered: boolean } | null {
  let inCode = false;
  let items: string[] = [];
  let numbered = false;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = /^\s?([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (m) {
      if (items.length === 0) numbered = /\d/.test(m[1]!);
      items.push(clip(plainText(m[2]!), 180));
      if (items.length >= max) break;
    } else if (line.trim() !== "" && !/^\s{2,}/.test(line)) {
      if (items.length >= 3) break; // the list ended
      items = [];
    }
  }
  return items.length >= 3 ? { items, numbered } : null;
}

export function diagramOf(markdown: string): string | undefined {
  return /```mermaid\s*\n([\s\S]*?)```/.exec(markdown)?.[1]?.trim();
}

/** What a card says about an answer: its first sentence and its list, or else its first sentences. */
function fromAnswer(markdown: string): Pick<StudyCard, "lead" | "points" | "numbered"> {
  const list = listOf(markdown);
  if (list) {
    const first = gistOf(markdown);
    const lead = first && !isFiller(first) && !list.items.some((i) => first.includes(i.slice(0, 30))) ? [first] : [];
    return { lead, points: list.items, numbered: list.numbered };
  }
  const sentences = sentencesOf(markdown, 4);
  const kept = sentences.filter((s) => !isFiller(s)).slice(0, 3);
  return { lead: kept.length ? kept : sentences.slice(0, 3), points: [], numbered: false };
}

/**
 * Study cards v2: an answer's opening chit-chat is not worth a line on a card.
 * "Sure!", "Great question.", "Here's a short version of each.", "You said yes to both, so…", a line that only leads into a list.
 */
export function isFiller(sentence: string): boolean {
  const s = sentence.trim();
  return (
    /^(sure|okay|ok|of course|absolutely|certainly|great question|good question|happy to help|let me|let's)\b/i.test(s) ||
    /\bhere('s| is| are)\b/i.test(s) ||
    /^you said yes\b/i.test(s) ||
    /:$/.test(s)
  );
}

/** A diagram shown on the card face is left out of "Full answer" (it would be drawn twice). */
const withoutDiagram = (markdown: string) => markdown.replace(/```mermaid\s*\n[\s\S]*?```/g, "*(The diagram is shown above.)*");

function branchTalk(messages: Message[]): string {
  return messages
    .map((m) => (m.role === "user" ? `**You asked:** ${m.content}` : m.content))
    .join("\n\n---\n\n");
}

function branchCard(d: ThreadDetail, label: string, parent: number | undefined): StudyCard {
  const firstAnswer = d.messages.find((m) => m.role === "assistant")?.content ?? "";
  const made = d.keyPoints && d.keyPoints.points.length > 0;
  const diagram = diagramOf(firstAnswer);
  return {
    id: d.thread.id,
    kind: "branch",
    title: branchName(d.thread),
    label,
    ...(d.thread.anchor ? { quote: clip(oneLine(d.thread.anchor.quote), 120) } : {}),
    ...(made ? { lead: [], points: d.keyPoints!.points, numbered: false } : fromAnswer(firstAnswer)),
    ...(diagram ? { diagram } : {}),
    full: diagram ? withoutDiagram(branchTalk(d.messages)) : branchTalk(d.messages),
    source: made ? "Key points you made" : "From the answer",
    tags: d.thread.topic ? [d.thread.topic] : [],
    ...(parent !== undefined ? { parent } : {}),
  };
}

function learnedCard(cards: StudyCard[]): StudyCard | null {
  const points = [...new Set(cards.filter((c) => c.kind === "branch" && c.source === "Key points you made").flatMap((c) => c.points))];
  const fromAnswers = points.length === 0;
  // Two branches often open with the same sentence: each line once.
  const lines = fromAnswers
    ? [...new Set(cards.filter((c) => c.kind !== "cover").map((c) => c.lead[0] ?? c.points[0]).filter((s): s is string => Boolean(s)))]
    : points;
  if (lines.length === 0) return null;
  return {
    id: "learned",
    kind: "learned",
    title: "What I learned",
    label: fromAnswers ? "The first line of each card" : "All your key points",
    lead: [],
    points: lines.slice(0, 8),
    numbered: false,
    source: fromAnswers ? "Make key points in a branch to fill this card" : "Key points you made",
    tags: [...new Set(cards.flatMap((c) => c.tags))],
  };
}

const dateOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("ch") ? "es" : "s"}`;

/** A chat: cover, its questions (small talk left out), each followed by its branches, then What I learned. */
export function buildChatDeck(
  chat: { conversation: Conversation; messages: Message[] },
  branches: ThreadDetail[],
): Deck {
  const asked = branches.filter((b) => b.messages.length > 0);
  const outline = buildOutline(chat.messages, asked.map((b) => b.thread));
  const items = visibleOutline(outline);
  const byId = new Map(asked.map((b) => [b.thread.id, b]));
  const cards: StudyCard[] = [];
  for (const it of items) {
    const ctx = replyContext(chat.messages, it.question.id);
    const answer = it.answer?.content ?? "";
    const diagram = diagramOf(answer);
    const at = cards.length + 1; // the cover comes first
    // "Draw it" asks about the answer before it: name the card after that question.
    const drawn = it.question.content === DRAW_IT_QUESTION ? items[items.indexOf(it) - 1] : undefined;
    cards.push({
      id: it.question.id,
      kind: "question",
      title: drawn ? `A diagram of question ${drawn.number}` : clip(oneLine(ctx ?? it.question.content), 140),
      number: it.number,
      label: "Question",
      ...(ctx ? { context: `You said “${oneLine(it.question.content)}” to this` } : {}),
      ...(answer ? fromAnswer(answer) : { lead: ["No answer yet."], points: [], numbered: false }),
      ...(diagram ? { diagram } : {}),
      ...(answer ? { full: diagram ? withoutDiagram(answer) : answer } : {}),
      source: "From the answer",
      tags: [],
      branchCount: it.branches.length,
    });
    for (const b of it.branches) {
      const d = byId.get(b.id);
      if (d) cards.push(branchCard(d, `Branch from question ${it.number}`, at));
    }
  }
  const questions = outline.length; // the same count as the chat header (fix 3)
  const branchCount = cards.filter((c) => c.kind === "branch").length;
  const first = items.find((i) => i.answer)?.answer?.content;
  const cover: StudyCard = {
    id: "cover",
    kind: "cover",
    title: chat.conversation.title,
    label: [plural(questions, "question"), plural(branchCount, "branch"), dateOf(chat.conversation.createdAt)].join(" · "),
    lead: first ? [gistOf(first)] : [],
    points: [],
    numbered: false,
    source: "",
    tags: [],
  };
  const end = learnedCard(cards);
  return { key: chat.conversation.id, title: chat.conversation.title, emoji: chat.conversation.emoji, cards: [cover, ...cards, ...(end ? [end] : [])] };
}

/** A Revision topic: its branches from every chat, then What I learned. */
export function buildTopicDeck(topic: string, items: RevisionItem[], details: ThreadDetail[]): Deck {
  const byId = new Map(details.filter((d) => d.messages.length > 0).map((d) => [d.thread.id, d]));
  const cards: StudyCard[] = [];
  for (const i of items) {
    const d = byId.get(i.thread.id);
    if (d) cards.push(branchCard(d, `Branch in ${i.emoji ? `${i.emoji} ` : ""}${i.conversationTitle}`, undefined));
  }
  const chats = new Set(items.map((i) => i.conversationId)).size;
  const cover: StudyCard = {
    id: "cover",
    kind: "cover",
    title: topic,
    label: `${plural(cards.length, "branch")} from ${plural(chats, "chat")}`,
    lead: [],
    points: [],
    numbered: false,
    source: "",
    tags: [],
  };
  const end = learnedCard(cards);
  return { key: `topic:${topic}`, title: topic, emoji: null, cards: [cover, ...cards, ...(end ? [end] : [])] };
}

/** "Copy as Markdown": the cards as notes to paste into another app. */
export function deckMarkdown(deck: Deck): string {
  const out: string[] = [];
  for (const c of deck.cards) {
    if (c.kind === "cover") {
      out.push(`# ${deck.emoji ? `${deck.emoji} ` : ""}${c.title}`, "", `_${c.label}_`);
      if (c.lead[0]) out.push("", c.lead[0]);
    } else {
      const head = c.kind === "question" ? `## ${c.number}. ${c.title}` : c.kind === "branch" ? `### Branch: ${c.title}` : `## ${c.title}`;
      out.push("", head);
      if (c.context) out.push("", `_${c.context}_`);
      if (c.quote) out.push("", `> ${c.quote}`);
      if (c.lead.length) out.push("", c.lead.join(" "));
      if (c.points.length) out.push("", ...c.points.map((p, i) => (c.numbered ? `${i + 1}. ${p}` : `- ${p}`)));
      if (c.diagram) out.push("", "```mermaid", c.diagram, "```");
      if (c.tags.length) out.push("", `Topic: ${c.tags.join(", ")}`);
    }
  }
  return `${out.join("\n").trim()}\n`;
}

export function fileNameOf(deck: Deck): string {
  const slug = deck.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "study"}-cards.html`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The tree at the bottom: where each card sits. Branches are leaves above their question. */
export interface SpineNode {
  x: number;
  y: number;
  kind: CardKind;
  label: string;
  parentX?: number;
}

export function spineOf(deck: Deck, width = 780): SpineNode[] {
  const n = deck.cards.length;
  const step = n > 1 ? (width - 60) / (n - 1) : 0;
  const xs = deck.cards.map((_, i) => 30 + i * step);
  return deck.cards.map((c, i) => ({
    x: xs[i]!,
    y: c.kind === "branch" ? (i % 2 ? 22 : 30) : 58,
    kind: c.kind,
    label: `Card ${i + 1}: ${c.title}`,
    ...(c.parent !== undefined ? { parentX: xs[c.parent]! } : {}),
  }));
}

/**
 * The downloaded file: the cards as drawn on screen (diagrams included), the same styles, and a small script
 * for arrows, keys, swipe and the tree. No links to anything: it opens offline in any browser.
 */
export function offlineHtml(deck: Deck, css: string, stageHtml: string, spineHtml: string): string {
  const title = escapeHtml(`${deck.emoji ? `${deck.emoji} ` : ""}${deck.title}`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}: study cards</title>
<style>
body { margin: 0; }
${css}
</style>
</head>
<body class="sc-open">
<div class="sc-overlay sc-file">
<div class="sc-bar">
<span class="sc-name">${title}</span>
<span class="sc-count" aria-live="polite"></span>
<button type="button" class="sc-btn" data-print="">Print or save as PDF</button>
</div>
${stageHtml}
<div class="sc-spine">${spineHtml}
<p class="sc-hint">← → to move · click a card or the tree to jump</p>
</div>
</div>
<script>
${OFFLINE_SCRIPT}
</script>
</body>
</html>
`;
}

const OFFLINE_SCRIPT = `(function () {
  var cards = [].slice.call(document.querySelectorAll(".sc-card"));
  var nodes = [].slice.call(document.querySelectorAll(".sc-node"));
  var count = document.querySelector(".sc-count");
  var at = 0;
  function go(i) {
    at = Math.max(0, Math.min(cards.length - 1, i));
    cards.forEach(function (c, j) {
      c.setAttribute("data-d", String(Math.max(-2, Math.min(2, j - at))));
      c.setAttribute("aria-hidden", String(j !== at));
      var inner = c.querySelector(".sc-inner");
      if (inner) inner.inert = j !== at;
    });
    nodes.forEach(function (n, j) { n.classList.toggle("on", j === at); });
    if (count) count.textContent = (at + 1) + " / " + cards.length;
  }
  cards.forEach(function (c, j) { c.addEventListener("click", function () { if (j !== at) go(j); }); });
  nodes.forEach(function (n, j) {
    n.addEventListener("click", function () { go(j); });
    n.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(j); } });
  });
  var prev = document.querySelector(".sc-prev"), next = document.querySelector(".sc-next");
  if (prev) prev.addEventListener("click", function () { go(at - 1); });
  if (next) next.addEventListener("click", function () { go(at + 1); });
  document.querySelector("[data-print]").addEventListener("click", function () { window.print(); });
  addEventListener("keydown", function (e) {
    if (e.key === "ArrowRight") go(at + 1);
    else if (e.key === "ArrowLeft") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(cards.length - 1);
  });
  var stage = document.querySelector(".sc-stage"), x0 = null;
  stage.addEventListener("touchstart", function (e) { x0 = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener("touchend", function (e) {
    if (x0 === null) return;
    var dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 40) go(at + (dx < 0 ? 1 : -1));
    x0 = null;
  });
  go(0);
})();`;
