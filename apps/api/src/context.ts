import { DEFAULT_PERSONA_ID, type Message, type Note, type Persona, type RunningNote } from "@study-tree/contracts";
import type { ChatContext, ChatTurn } from "./provider.ts";

/**
 * The context builder: decides exactly what the stateless AI sees (proposal 3c).
 * Main chat: recent main messages + the new question.
 * Branch: the main chat up to and including the highlighted message (never later ones),
 * then the highlighted quote, then the branch's own messages + the new question.
 */
/** Item 13 (UX review 10 Dec): the app draws ```mermaid blocks as diagrams. */
export const DIAGRAM_RULES = [
  "When the idea is a flow, steps in order, parts that talk to each other, or states, add one small diagram",
  "as a ```mermaid code block (flowchart, sequenceDiagram, stateDiagram-v2, mindmap, timeline or quadrantChart).",
  "At most one diagram per answer and at most 12 boxes. Short labels in plain words. In a flowchart put each label in double quotes; in other diagrams use no quotes.",
  "For a flowchart with more than 4 boxes, draw it top to bottom (flowchart TD).",
  // Colour by meaning and icons (12 Dec).
  'In a flowchart, mark boxes by meaning: add :::start, :::step, :::check, :::problem or :::result after a box (for example B["Run tests"]:::check). Never write colours or classDef.',
  'In a flowchart you may give up to 3 boxes an icon, written A@{ icon: "st:server", form: "rounded", label: "Server", pos: "b" }, with a name from the picture icon list.',
  "Put one sentence before the diagram that says what it shows. No diagram for a plain definition.",
  // Charts and maths (12 Dec).
  "When an answer compares numbers (costs, speeds, counts, sizes, a trend), you may add one chart as a ```vega-lite code block:",
  "valid Vega-Lite JSON, a bar, line or arc chart, at most 12 values, the values written inside the block under data.values, never a data url.",
  "Put one sentence before the chart that says what it shows. No chart when there are fewer than 3 numbers.",
  // Wiggers diagram (16 Dec): the app draws it from built-in values, so Claude never writes the curves.
  "When you explain the cardiac cycle, heart sounds or valve timing, you may add the app's Wiggers diagram as a ```wiggers code block holding one line,",
  "highlight: <phase>, where phase is atrial systole, late diastole, isovolumic contraction, ejection, isovolumic relaxation or filling (or no line at all). Never draw it yourself.",
  "Write maths only between $$ and $$ (KaTeX), for example $$p = \\frac{1}{6}$$; a single $ is a price, never maths.",
].join(" ");

/**
 * Teaching blocks (12 Dec, B2): the AI may mark parts of a longer answer; the app draws them as designed pieces.
 * A practice question is a check block, so the app can show it as a card you tap.
 */
/** The icons the app ships (apps/web/src/icons.json; a test keeps the two in step). */
export const ICON_NAMES = "user, users, team, browser, phone, laptop, server, database, cloud, container, box, network, api, code, terminal, file, folder, git, build, deploy, pipeline, settings, tool, package, test, check, cross, bug, warning, shield, lock, key, eye, search, filter, list, clock, timer, speed, chart, trend, money, mail, message, bell, calendar, book, idea, brain, target, flag, star, heart, home, layers, puzzle, link, refresh, repeat, arrow, play, stop, pause, upload, download, trash, robot, sparkles, globe, map, route, scale, question, info, camera, monitor, cpu, hard";

export const BLOCK_RULES = [
  "The app draws these fenced code blocks as designed parts: keyidea, steps, example, watchout, check and picture.",
  "When an answer will be longer than about 150 words, its first part must be a keyidea block with the main point in one or two sentences.",
  "Use a steps block for a process or a how-to, an example block for a worked case, and a watchout block for a common mistake or trap.",
  "Use at most three blocks in one answer, and none in a short answer; everything else is normal text.",
  "A steps block is a numbered list, one step per line.",
  "A check block has a question, options A) to D) each on its own line, then 'Answer: <letter>' and 'Why: <one sentence>'.",
  "Write any practice question as a check block.",
  // Picture block (12 Dec).
  "When a concept has 2 to 8 parts that fit a shape, you may add one picture block: steps in order, a cycle that repeats, layers from top to bottom, a hub (the main idea first, then its parts), or two things compared.",
  "A picture block: the first line 'layout: steps', 'layout: cycle', 'layout: layers', 'layout: hub' or 'layout: compare', then 'title: <short title>', then one line per part: '<icon> | <name, 1 to 4 words> | <one short line>'.",
  "For compare, start each of the two sides with 'side: <name>' and put its parts under it.",
  `Icons only from this list: ${ICON_NAMES}.`,
  "Use a picture for the parts of an idea and a mermaid diagram for a flow with choices or messages, not both for the same idea.",
].join(" ");

export const SYSTEM_PROMPT = [
  "You are a patient teacher helping one learner study.",
  "Explain in plain words and short sentences. Use a small example when it helps.",
  "Keep answers short unless the learner asks for more. Use markdown for lists, tables and code.",
  DIAGRAM_RULES,
  BLOCK_RULES,
].join(" ");

const BRANCH_RULES = [
  "This is a side question: the learner highlighted part of an earlier answer and asks about it.",
  "Answer about that part only. Do not move the main lesson forward.",
  // Teaching blocks, A2 (12 Dec): every persona, every branch.
  "Do not add practice questions, quizzes or study tips here unless the learner asks for them.",
].join(" ");

export const BRANCH_SYSTEM_PROMPT = `${SYSTEM_PROMPT} ${BRANCH_RULES}`;

/** Personas (11 Dec): the app's own rules, always last, whatever the persona says. */
export const APP_RULES = [
  "Use plain words. Keep answers short unless the learner asks for more. Use markdown for lists, tables and code.",
  DIAGRAM_RULES,
  BLOCK_RULES,
  "Be honest: say when you are not sure, and do not make up facts, names or numbers.",
].join(" ");

/**
 * Personas (11 Dec): the system prompt from four parts (role, about the learner, goal, how to answer) plus the app's rules.
 * Empty parts are left out. The default persona with no background and no goal gives exactly today's prompt.
 */
export function buildSystemPrompt(input: {
  persona: Pick<Persona, "id" | "role" | "how">;
  background?: string | null | undefined;
  goal?: string | null | undefined;
  branch?: boolean | undefined;
}): string {
  const background = input.background?.trim();
  const goal = input.goal?.trim();
  let prompt: string;
  if (input.persona.id === DEFAULT_PERSONA_ID && !background && !goal) {
    prompt = SYSTEM_PROMPT;
  } else {
    // "You are a ..." typed into your own persona is not doubled.
    const role = input.persona.role.trim().replace(/^you are\s+/i, "").replace(/[.\s]+$/, "");
    const how = input.persona.how.trim();
    prompt = [
      `You are ${role}, helping one learner study.`,
      background
        ? `The learner says about themself: "${background}". Use this only when it helps the answer. Do not bring it into unrelated topics.`
        : "",
      goal ? `Their goal for this chat: "${goal}".` : "",
      how,
      APP_RULES,
    ].filter(Boolean).join(" ");
  }
  return input.branch ? `${prompt} ${BRANCH_RULES}` : prompt;
}

/** How many earlier main-chat messages the AI sees. Keeps cost steady as chats grow. */
export const MAX_HISTORY_MESSAGES = 12;
/** How many main-chat messages (ending at the highlighted one) a branch sees. N = 6 in the proposal. */
export const BRANCH_MAIN_MESSAGES = 6;
/** How many of the branch's own earlier messages the AI sees. */
export const MAX_BRANCH_MESSAGES = 12;

const usable = (ms: Message[]) => ms.filter((m) => m.content.trim().length > 0 && m.status !== "failed");

function lastN(ms: Message[], n: number): Message[] {
  let recent = usable(ms).slice(-n);
  // The API expects the conversation to start with a user turn.
  while (recent[0]?.role === "assistant") recent = recent.slice(1);
  return recent;
}

/** Appends a turn, merging two turns in a row from the same side (e.g. after a failed answer). */
function push(turns: ChatTurn[], role: ChatTurn["role"], content: string) {
  const last = turns.at(-1);
  if (last && last.role === role) last.content += `\n\n${content}`;
  else turns.push({ role, content });
}

/** Bring back (12 Dec): what the learner worked out in side chats, added to the system prompt of the thread they came back to. */
export function withBroughtBack(system: string, notes: Pick<Note, "quote" | "body">[]): string {
  if (notes.length === 0) return system;
  const lines = notes.map((n) => `- About "${n.quote.replace(/\s+/g, " ").trim().slice(0, 200)}": ${n.body.trim()}`);
  return `${system} The learner worked these out in side chats, in their own words. Build on them when it helps:\n${lines.join("\n")}`;
}

/** What Claude saw (12 Dec): the ids of a main chat's messages that buildMainContext sends. */
export function mainIncluded(history: Message[]): string[] {
  return lastN(history, MAX_HISTORY_MESSAGES).map((m) => m.id);
}

/** What Claude saw: for each level, the ids buildNestedBranchContext sends; then this side chat's own. */
export function nestedIncluded(levels: TrailLevel[], branchMessages: Message[]): { levels: string[][]; own: string[] } {
  return {
    levels: levels.map((level, i) => {
      const at = level.messages.findIndex((m) => m.id === level.anchorMessageId);
      const upToAnchor = at === -1 ? [] : level.messages.slice(0, at + 1);
      return lastN(usable(upToAnchor), i === 0 ? BRANCH_MAIN_MESSAGES : NESTED_LEVEL_MESSAGES).map((m) => m.id);
    }),
    own: usable(branchMessages).slice(-MAX_BRANCH_MESSAGES).map((m) => m.id),
  };
}

/** sent: long chats (13 Dec): the window's messages (windowOf); without it, the last MAX_HISTORY_MESSAGES. */
export function buildMainContext(history: Message[], newQuestion: string, system: string = SYSTEM_PROMPT, sent?: Message[]): ChatContext {
  const turns: ChatTurn[] = [];
  for (const m of sent ?? lastN(history, MAX_HISTORY_MESSAGES)) push(turns, m.role, m.content);
  push(turns, "user", newQuestion);
  return { system, turns };
}

export function highlightNote(quote: string): string {
  const quoted = quote.trim().split("\n").map((line) => `> ${line}`).join("\n");
  return `I highlighted this part of your answer:\n\n${quoted}\n\nMy question is about it.`;
}

/** Nested side chats (12 Dec): from a side chat inside a side chat, the last few messages of each level up the trail. */
export const NESTED_LEVEL_MESSAGES = 4;

/** One step up the trail: the thread a side chat came from, the answer in it, and the words highlighted there. */
export interface TrailLevel {
  messages: Message[];
  anchorMessageId: string;
  quote: string;
}

/**
 * Claude sees the whole trail: the main chat up to the first highlight, then each side chat up to the next
 * highlight (a few messages each), each highlight note, then this side chat's own messages and the new question.
 */
export function buildNestedBranchContext(input: {
  levels: TrailLevel[];
  branchMessages: Message[];
  newQuestion: string;
  system?: string;
  /** Long chats (13 Dec): this side chat's messages to send (windowOf); without it, its last MAX_BRANCH_MESSAGES. */
  own?: Message[];
}): ChatContext {
  const turns: ChatTurn[] = [];
  input.levels.forEach((level, i) => {
    const at = level.messages.findIndex((m) => m.id === level.anchorMessageId);
    const upToAnchor = at === -1 ? [] : level.messages.slice(0, at + 1);
    const keep = i === 0 ? BRANCH_MAIN_MESSAGES : NESTED_LEVEL_MESSAGES;
    for (const m of lastN(usable(upToAnchor), keep)) push(turns, m.role, m.content);
    push(turns, "user", highlightNote(level.quote));
  });
  for (const m of input.own ?? usable(input.branchMessages).slice(-MAX_BRANCH_MESSAGES)) push(turns, m.role, m.content);
  push(turns, "user", input.newQuestion);
  return { system: input.system ?? BRANCH_SYSTEM_PROMPT, turns };
}

export function buildBranchContext(input: {
  mainMessages: Message[];
  anchorMessageId: string;
  quote: string;
  branchMessages: Message[];
  newQuestion: string;
  /** Personas: built with branch: true. Defaults to today's branch prompt. */
  system?: string;
}): ChatContext {
  const at = input.mainMessages.findIndex((m) => m.id === input.anchorMessageId);
  // The past, not the future: nothing after the highlighted message.
  const upToAnchor = at === -1 ? [] : input.mainMessages.slice(0, at + 1);

  const turns: ChatTurn[] = [];
  for (const m of lastN(upToAnchor, BRANCH_MAIN_MESSAGES)) push(turns, m.role, m.content);
  push(turns, "user", highlightNote(input.quote));
  // The branch's own history may start with an answer once capped; the highlight note keeps the order valid.
  for (const m of usable(input.branchMessages).slice(-MAX_BRANCH_MESSAGES)) push(turns, m.role, m.content);
  push(turns, "user", input.newQuestion);
  return { system: input.system ?? BRANCH_SYSTEM_PROMPT, turns };
}

/* ---------------- Long chats don't forget their start (13 Dec) ---------------- */

/** The recent part of a chat or side chat is kept up to about this many tokens (Q1). */
export const WINDOW_TOKENS = 8000;
/** The running note is updated once at least this many messages have left the window since the last update (Q2). */
export const FOLD_AFTER = 4;
/** While a fold is pending (or failed), messages that left the window are still sent in full: at most this many. */
export const MAX_UNFOLDED = 12;
/** Earlier questions Claude may open per answer (Q3). */
export const MAX_LOOKUPS = 3;

/** A message's size in tokens: the stored count for answers, else about 4 characters a token. No extra calls. */
export const tokensOf = (m: Message) =>
  m.role === "assistant" && m.outputTokens ? m.outputTokens : Math.ceil(m.content.length / 4);

export interface ChatWindow {
  /** Sent in full, in order (starts with a question). */
  sent: Message[];
  /** Earlier messages that are not sent (covered by the running note, or listed in the index). */
  notSent: Message[];
  /** Messages that left the window and are not in the running note yet. */
  toFold: Message[];
}

/**
 * Which messages are sent in full. From the end, messages are kept while they fit the token budget (always
 * the last question and answer). Earlier ones the running note doesn't cover yet are still sent, up to
 * MAX_UNFOLDED, so nothing is lost while the note catches up.
 */
export function windowOf(history: Message[], coversThroughId: string | null, budget = WINDOW_TOKENS): ChatWindow {
  const ms = usable(history);
  let start = ms.length;
  let total = 0;
  while (start > 0) {
    const t = tokensOf(ms[start - 1]!);
    if (total + t > budget && ms.length - start >= 2) break;
    total += t;
    start -= 1;
  }
  while (start < ms.length && ms[start]!.role === "assistant") start += 1;
  const covered = coversThroughId ? ms.findIndex((m) => m.id === coversThroughId) : -1;
  const firstUncovered = covered + 1;
  let sentFrom = start;
  if (firstUncovered < start) {
    sentFrom = Math.max(firstUncovered, start - MAX_UNFOLDED);
    while (sentFrom < start && ms[sentFrom]!.role === "assistant") sentFrom += 1;
  }
  return {
    sent: ms.slice(sentFrom),
    notSent: ms.slice(0, sentFrom),
    toFold: firstUncovered < start ? ms.slice(firstUncovered, start) : [],
  };
}

/** Question numbers in a thread: the n-th question asked there (counting every question, as on screen). */
export function questionNumbers(history: Message[]): Map<string, number> {
  const nums = new Map<string, number>();
  let n = 0;
  for (const m of history) if (m.role === "user") nums.set(m.id, ++n);
  return nums;
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** One index line per earlier question that is not sent: "Q3. What is chunking? · side chats: "Chunk size"". Made by code. */
export function indexLines(notSent: Message[], nums: Map<string, number>, sideChatsOf: (answerId: string) => string[] = () => []): { n: number; line: string }[] {
  const out: { n: number; line: string }[] = [];
  notSent.forEach((m, i) => {
    if (m.role !== "user") return;
    const n = nums.get(m.id);
    if (n === undefined) return;
    const answer = notSent[i + 1]?.role === "assistant" ? notSent[i + 1]! : null;
    const sides = answer ? sideChatsOf(answer.id) : [];
    out.push({ n, line: `Q${n}. ${oneLine(m.content, 110)}${sides.length ? ` · side chats: ${sides.map((s) => `"${oneLine(s, 50)}"`).join(", ")}` : ""}` });
  });
  return out;
}

/** The running note and the index, added to the system prompt. Empty when there is nothing earlier. */
export function withEarlier(system: string, note: RunningNote | null, index: { n: number; line: string }[], canLookUp: boolean): string {
  const parts: string[] = [];
  if (note) {
    parts.push(`Notes so far on this conversation (they cover questions 1 to ${note.coversQuestions}; those messages are not repeated below):`);
    if (note.gist) parts.push(`Gist: ${note.gist}`);
    if (note.points.length) parts.push(`Key points:\n${note.points.map((p) => `- ${p}`).join("\n")}`);
    if (note.exact.length) parts.push(`Exact (word for word):\n${note.exact.map((p) => `- ${p}`).join("\n")}`);
    if (note.open.length) parts.push(`Still open:\n${note.open.map((p) => `- ${p}`).join("\n")}`);
  }
  if (index.length) {
    parts.push([
      "Earlier questions in this conversation, not repeated below:",
      ...index.map((x) => x.line),
      canLookUp
        ? `If the notes are not enough to answer well, open an earlier question with the open_earlier_question tool (at most ${MAX_LOOKUPS} per answer). Don't open one you don't need.`
        : "",
    ].filter(Boolean).join("\n"));
  }
  return parts.length ? `${system}\n\n${parts.join("\n\n")}` : system;
}
