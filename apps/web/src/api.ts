import {
  ConversationDetail,
  ConversationList,
  CreatedConversation,
  HealthResponse,
  StreamEvent,
} from "@study-tree/contracts";

/** Every call to the local server goes through here, checked against the shared contracts. */

async function getJson<T>(url: string, schema: { parse(v: unknown): T }, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return schema.parse(await res.json());
}

export const api = {
  health: () => getJson("/api/health", HealthResponse),
  listConversations: () => getJson("/api/conversations", ConversationList),
  createConversation: () => getJson("/api/conversations", CreatedConversation, { method: "POST" }),
  getConversation: (id: string) => getJson(`/api/conversations/${id}`, ConversationDetail),
};

/** Sends a question and calls onEvent for each server-sent event until the stream ends. */
export async function sendMessage(
  threadId: string,
  content: string,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/threads/${threadId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
    signal,
  });
  if (!res.ok || !res.body) {
    const reason = await res.json().catch(() => null) as { error?: string } | null;
    throw new Error(reason?.error ?? `HTTP ${res.status}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let cut = buffer.indexOf("\n\n");
    while (cut !== -1) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (chunk.startsWith("data: ")) onEvent(StreamEvent.parse(JSON.parse(chunk.slice(6))));
      cut = buffer.indexOf("\n\n");
    }
  }
}
