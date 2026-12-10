import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Markdown from "react-markdown";
import type { Conversation, HealthResponse, Message, Thread } from "@study-tree/contracts";
import { api, sendMessage } from "./api.ts";

type Health = { kind: "checking" } | { kind: "ok"; health: HealthResponse } | { kind: "down" };

interface Open {
  conversation: Conversation;
  mainThread: Thread;
  messages: Message[];
}

export function App() {
  const [health, setHealth] = useState<Health>({ kind: "checking" });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  // Every switch of chat gets a number; a slow load that finishes after a newer switch is ignored.
  const navSeq = useRef(0);
  const creatingRef = useRef<Promise<Open> | null>(null);

  const refreshList = useCallback(async () => {
    const { conversations } = await api.listConversations();
    setConversations(conversations);
    return conversations;
  }, []);

  const openConversation = useCallback(async (id: string) => {
    const seq = ++navSeq.current;
    setError(null);
    const detail = await api.getConversation(id);
    if (seq !== navSeq.current) return;
    setOpen(detail);
    localStorage.setItem("study-tree:last-conversation", id);
  }, []);

  useEffect(() => {
    api.health()
      .then((h) => setHealth({ kind: "ok", health: h }))
      .catch(() => setHealth({ kind: "down" }));
    const atStart = navSeq.current;
    refreshList()
      .then((list) => {
        // The learner already opened or started a chat while the list loaded: leave it alone.
        if (navSeq.current !== atStart) return;
        const last = localStorage.getItem("study-tree:last-conversation");
        const pick = list.find((c) => c.id === last) ?? list[0];
        if (pick) void openConversation(pick.id);
      })
      .catch(() => setError("Could not load your chats. Is the server running?"));
  }, [refreshList, openConversation]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [open?.messages.length, streaming]);

  /**
   * Starts a new chat. While it is being created, a Send waits for it
   * instead of creating a second chat (a quick New chat then Send made two).
   */
  function startChat(): Promise<Open> {
    if (creatingRef.current) return creatingRef.current;
    const seq = ++navSeq.current;
    setError(null);
    const p = api.createConversation().then((created) => {
      const fresh: Open = { ...created, messages: [] };
      if (seq === navSeq.current) {
        setOpen(fresh);
        localStorage.setItem("study-tree:last-conversation", created.conversation.id);
      }
      return fresh;
    }).finally(() => {
      creatingRef.current = null;
    });
    creatingRef.current = p;
    return p;
  }

  async function newChat() {
    await startChat();
    await refreshList();
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if (!content || streaming !== null) return;
    const target = creatingRef.current ? await creatingRef.current : open ?? (await startChat());
    const threadId = target.mainThread.id;
    setDraft("");
    setError(null);
    setStreaming("");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendMessage(threadId, content, (event) => {
        if (event.type === "user") {
          setOpen((o) => (o ? { ...o, messages: [...o.messages, event.message] } : o));
        } else if (event.type === "delta") {
          setStreaming((s) => (s ?? "") + event.text);
        } else if (event.type === "done") {
          setOpen((o) => (o ? { ...o, conversation: event.conversation, messages: [...o.messages, event.message] } : o));
          setStreaming(null);
        } else {
          const partial = event.message;
          if (partial) setOpen((o) => (o ? { ...o, messages: [...o.messages, partial] } : o));
          setStreaming(null);
          setError(event.error);
        }
      }, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStreaming(null);
      abortRef.current = null;
      await refreshList();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">Study tree</div>
        <button type="button" className="newchat" onClick={() => void newChat()}>
          + New chat
        </button>
        <nav aria-label="Chats">
          <h2 className="side-head">Chats</h2>
          {conversations.length === 0 && <p className="muted">No chats yet.</p>}
          <ul className="chat-list">
            {conversations.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={c.id === open?.conversation.id ? "chat-link on" : "chat-link"}
                  aria-current={c.id === open?.conversation.id ? "page" : undefined}
                  onClick={() => void openConversation(c.id)}
                >
                  {c.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <p role="status" className={`status ${health.kind}`}>
          {health.kind === "checking" && "Checking the server…"}
          {health.kind === "ok" &&
            `Server: ok (${health.health.provider} provider${health.health.model ? `, ${health.health.model}` : ""})`}
          {health.kind === "down" && "Server: not reachable"}
        </p>
      </aside>

      <main className="main">
        <header className="head">
          <h1>{open?.conversation.title ?? "Study tree"}</h1>
        </header>

        <div className="msgs" aria-live="polite">
          {!open && <p className="muted">Start a new chat, or ask your first question below.</p>}
          {open?.messages.map((m) => (
            <article key={m.id} className={`msg ${m.role}`} aria-label={m.role === "user" ? "Your message" : "Answer"}>
              <div className="who">{m.role === "user" ? "You" : "AI"}</div>
              {m.role === "user" ? (
                <div className="bubble">{m.content}</div>
              ) : (
                <div className="answer">
                  <Markdown>{m.content}</Markdown>
                  {m.status === "interrupted" && <p className="note">This answer was cut off.</p>}
                </div>
              )}
            </article>
          ))}
          {streaming !== null && (
            <article className="msg assistant" aria-label="Answer" aria-busy="true">
              <div className="who">AI</div>
              <div className="answer">
                {streaming ? <Markdown>{streaming}</Markdown> : <p className="muted">Thinking…</p>}
              </div>
            </article>
          )}
          {error && <p role="alert" className="error">{error}</p>}
          <div ref={endRef} />
        </div>

        <form className="input" onSubmit={(e) => void submit(e)}>
          <textarea
            aria-label="Your message"
            placeholder="Type your message… (Enter to send, Shift+Enter for a new line)"
            value={draft}
            rows={2}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {streaming !== null ? (
            <button type="button" onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" disabled={!draft.trim()}>Send</button>
          )}
        </form>
      </main>
    </div>
  );
}
