import type { Message } from "@study-tree/contracts";
import type { ChatContext } from "./provider.ts";

/**
 * The context builder: decides exactly what the stateless AI sees (proposal 3c).
 * Step 2 covers the main thread. Branch context (history up to the highlight + the quote) arrives in step 3.
 */
export const SYSTEM_PROMPT = [
  "You are a patient teacher helping one learner study.",
  "Explain in plain words and short sentences. Use a small example when it helps.",
  "Keep answers short unless the learner asks for more. Use markdown for lists and code.",
].join(" ");

/** How many earlier messages the AI sees. Keeps cost steady as chats grow. */
export const MAX_HISTORY_MESSAGES = 12;

export function buildMainContext(history: Message[], newQuestion: string): ChatContext {
  const usable = history.filter((m) => m.content.trim().length > 0 && m.status !== "failed");
  let recent = usable.slice(-MAX_HISTORY_MESSAGES);
  // The API expects the conversation to start with a user turn.
  while (recent[0]?.role === "assistant") recent = recent.slice(1);

  const turns: ChatContext["turns"] = [];
  for (const m of recent) {
    const last = turns.at(-1);
    // Two turns in a row from the same side (e.g. after a failed answer) are merged.
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  const last = turns.at(-1);
  if (last?.role === "user") last.content += `\n\n${newQuestion}`;
  else turns.push({ role: "user", content: newQuestion });

  return { system: SYSTEM_PROMPT, turns };
}
