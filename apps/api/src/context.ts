import { DEFAULT_PERSONA_ID, type Message, type Persona } from "@study-tree/contracts";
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
  "Put one sentence before the diagram that says what it shows. No diagram for a plain definition.",
  // Charts and maths (12 Dec).
  "When an answer compares numbers (costs, speeds, counts, sizes, a trend), you may add one chart as a ```vega-lite code block:",
  "valid Vega-Lite JSON, a bar, line or arc chart, at most 12 values, the values written inside the block under data.values, never a data url.",
  "Put one sentence before the chart that says what it shows. No chart when there are fewer than 3 numbers.",
  "Write maths only between $$ and $$ (KaTeX), for example $$p = \\frac{1}{6}$$; a single $ is a price, never maths.",
].join(" ");

/**
 * Teaching blocks (12 Dec, B2): the AI may mark parts of a longer answer; the app draws them as designed pieces.
 * A practice question is a check block, so the app can show it as a card you tap.
 */
export const BLOCK_RULES = [
  "The app draws these fenced code blocks as designed parts: keyidea, steps, example, watchout and check.",
  "When an answer will be longer than about 150 words, its first part must be a keyidea block with the main point in one or two sentences.",
  "Use a steps block for a process or a how-to, an example block for a worked case, and a watchout block for a common mistake or trap.",
  "Use at most three blocks in one answer, and none in a short answer; everything else is normal text.",
  "A steps block is a numbered list, one step per line.",
  "A check block has a question, options A) to D) each on its own line, then 'Answer: <letter>' and 'Why: <one sentence>'.",
  "Write any practice question as a check block.",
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

export function buildMainContext(history: Message[], newQuestion: string, system: string = SYSTEM_PROMPT): ChatContext {
  const turns: ChatTurn[] = [];
  for (const m of lastN(history, MAX_HISTORY_MESSAGES)) push(turns, m.role, m.content);
  push(turns, "user", newQuestion);
  return { system, turns };
}

export function highlightNote(quote: string): string {
  const quoted = quote.trim().split("\n").map((line) => `> ${line}`).join("\n");
  return `I highlighted this part of your answer:\n\n${quoted}\n\nMy question is about it.`;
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
