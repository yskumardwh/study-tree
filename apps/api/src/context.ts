import type { Message } from "@study-tree/contracts";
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
  "as a ```mermaid code block (flowchart, sequenceDiagram, stateDiagram-v2 or mindmap).",
  "At most one diagram per answer and at most 12 boxes. Short labels in plain words, each label in double quotes.",
  "Put one sentence before the diagram that says what it shows. No diagram for a plain definition.",
].join(" ");

export const SYSTEM_PROMPT = [
  "You are a patient teacher helping one learner study.",
  "Explain in plain words and short sentences. Use a small example when it helps.",
  "Keep answers short unless the learner asks for more. Use markdown for lists, tables and code.",
  DIAGRAM_RULES,
].join(" ");

export const BRANCH_SYSTEM_PROMPT = [
  SYSTEM_PROMPT,
  "This is a side question: the learner highlighted part of an earlier answer and asks about it.",
  "Answer about that part only. Do not move the main lesson forward.",
].join(" ");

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

export function buildMainContext(history: Message[], newQuestion: string): ChatContext {
  const turns: ChatTurn[] = [];
  for (const m of lastN(history, MAX_HISTORY_MESSAGES)) push(turns, m.role, m.content);
  push(turns, "user", newQuestion);
  return { system: SYSTEM_PROMPT, turns };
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
  return { system: BRANCH_SYSTEM_PROMPT, turns };
}
