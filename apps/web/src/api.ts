import {
  ConversationDetail,
  ConversationList,
  CreatedConversation,
  HealthResponse,
  StreamEvent,
  ThreadDetail,
  ThreadResponse,
  type Anchor,
} from "@study-tree/contracts";

/** Every call to the local server goes through here, checked against the shared contracts. */

async function getJson<T>(url: string, schema: { parse(v: unknown): T }, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const reason = await res.json().catch(() => null) as { error?: string } | null;
    throw new Error(reason?.error ?? `HTTP ${res.status}`);
  }
  return schema.parse(await res.json());
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  health: () => getJson("/api/health", HealthResponse),
  listConversations: () => getJson("/api/conversations", ConversationList),
  createConversation: () => getJson("/api/conversations", CreatedConversation, { method: "POST" }),
  getConversation: (id: string) => getJson(`/api/conversations/${id}`, ConversationDetail),
  createBranch: (mainThreadId: string, anchor: Anchor) =>
    getJson(`/api/threads/${mainThreadId}/branches`, ThreadResponse, jsonBody("POST", anchor)),
  getThread: (id: string) => getJson(`/api/threads/${id}`, ThreadDetail),
  renameThread: (id: string, title: string) =>
    getJson(`/api/threads/${id}`, ThreadResponse, jsonBody("PATCH", { title })),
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
