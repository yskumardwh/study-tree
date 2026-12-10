import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Conversation, HealthResponse, Message, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { BranchPanel } from "./BranchPanel.tsx";
import { Composer, MessageList } from "./parts.tsx";
import { readHighlight, type PendingHighlight } from "./selection.ts";
import { useStreamer } from "./useStreamer.ts";

type Health = { kind: "checking" } | { kind: "ok"; health: HealthResponse } | { kind: "down" };

interface Open {
  conversation: Conversation;
  mainThread: Thread;
  messages: Message[];
  branches: Thread[];
}

interface OpenBranch {
  thread: Thread;
  messages: Message[];
}

const LAST_CHAT = "study-tree:last-conversation";

export function App() {
  const [health, setHealth] = useState<Health>({ kind: "checking" });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [branch, setBranch] = useState<OpenBranch | null>(null);
  const [pending, setPending] = useState<PendingHighlight | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const main = useStreamer();
  const side = useStreamer();
  const msgsRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  // Every switch of chat (or branch) gets a number; a slow load that finishes after a newer switch is ignored.
  const navSeq = useRef(0);
  const branchSeq = useRef(0);
  const creatingRef = useRef<Promise<Open> | null>(null);

  const refreshList = useCallback(async () => {
    const { conversations } = await api.listConversations();
    setConversations(conversations);
    return conversations;
  }, []);

  const openConversation = useCallback(async (id: string) => {
    const seq = ++navSeq.current;
    setLoadError(null);
    main.setError(null);
    setBranch(null);
    setPending(null);
    const detail = await api.getConversation(id);
    if (seq !== navSeq.current) return;
    setOpen(detail);
    localStorage.setItem(LAST_CHAT, id);
  }, [main.setError]);

  useEffect(() => {
    api.health()
      .then((h) => setHealth({ kind: "ok", health: h }))
      .catch(() => setHealth({ kind: "down" }));
    const atStart = navSeq.current;
    refreshList()
      .then((list) => {
        // The learner already opened or started a chat while the list loaded: leave it alone.
        if (navSeq.current !== atStart) return;
        const last = localStorage.getItem(LAST_CHAT);
        const pick = list.find((c) => c.id === last) ?? list[0];
        if (pick) void openConversation(pick.id);
      })
      .catch(() => setLoadError("Could not load your chats. Is the server running?"));
  }, [refreshList, openConversation]);

  const mainStreaming = open && main.threadId === open.mainThread.id ? main.streaming : null;
  const sideStreaming = branch && side.threadId === branch.thread.id ? side.streaming : null;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [open?.messages.length, mainStreaming]);

  // Highlight to ask (F2): watch the selection inside the main chat's answers.
  useEffect(() => {
    const onChange = () => setPending(msgsRef.current ? readHighlight(msgsRef.current) : null);
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  const branchesByMessage = useMemo(() => {
    const map = new Map<string, Thread[]>();
    for (const b of open?.branches ?? []) {
      if (!b.anchor) continue;
      map.set(b.anchor.messageId, [...(map.get(b.anchor.messageId) ?? []), b]);
    }
    return map;
  }, [open?.branches]);

  /**
   * Starts a new chat. While it is being created, a Send waits for it
   * instead of creating a second chat (a quick New chat then Send made two).
   */
  function startChat(): Promise<Open> {
    if (creatingRef.current) return creatingRef.current;
    const seq = ++navSeq.current;
    setLoadError(null);
    setBranch(null);
    setPending(null);
    const p = api.createConversation().then((created) => {
      const fresh: Open = { ...created, messages: [], branches: [] };
      if (seq === navSeq.current) {
        setOpen(fresh);
        localStorage.setItem(LAST_CHAT, created.conversation.id);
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

  async function sendMain(text: string) {
    const target = creatingRef.current ? await creatingRef.current : open ?? (await startChat());
    const tid = target.mainThread.id;
    const mine = (o: Open | null) => o !== null && o.mainThread.id === tid;
    await main.run(tid, text, {
      onUser: (m) => setOpen((o) => (o && mine(o) ? { ...o, messages: [...o.messages, m] } : o)),
      onAnswer: (m, conversation) =>
        setOpen((o) =>
          o && mine(o) ? { ...o, conversation: conversation ?? o.conversation, messages: [...o.messages, m] } : o,
        ),
    });
    await refreshList();
  }

  function replaceBranchThread(t: Thread) {
    setOpen((o) => (o ? { ...o, branches: o.branches.map((b) => (b.id === t.id ? t : b)) } : o));
    setBranch((b) => (b && b.thread.id === t.id ? { ...b, thread: t } : b));
  }

  async function sendBranch(text: string) {
    if (!branch) return;
    const tid = branch.thread.id;
    await side.run(tid, text, {
      onUser: (m, t) => {
        setBranch((b) => (b && b.thread.id === tid ? { thread: t, messages: [...b.messages, m] } : b));
        replaceBranchThread(t);
      },
      onAnswer: (m) => setBranch((b) => (b && b.thread.id === tid ? { ...b, messages: [...b.messages, m] } : b)),
    });
    await refreshList();
  }

  async function askAboutHighlight() {
    if (!pending || !open) return;
    const { messageId, start, end, quote } = pending;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    const seq = ++branchSeq.current;
    side.setError(null);
    try {
      const { thread } = await api.createBranch(open.mainThread.id, { messageId, start, end, quote });
      setOpen((o) => (o && o.mainThread.id === thread.parentThreadId ? { ...o, branches: [...o.branches, thread] } : o));
      if (seq === branchSeq.current) setBranch({ thread, messages: [] });
    } catch (err) {
      main.setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function openBranch(t: Thread) {
    const seq = ++branchSeq.current;
    side.setError(null);
    const detail = await api.getThread(t.id);
    if (seq === branchSeq.current) setBranch(detail);
  }

  async function renameBranch(title: string) {
    if (!branch) return;
    const { thread } = await api.renameThread(branch.thread.id, title);
    replaceBranchThread(thread);
  }

  return (
    <div className={branch ? "shell with-branch" : "shell"}>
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

        <div
          className="msgs"
          aria-live="polite"
          ref={msgsRef}
          onScroll={() => setPending(msgsRef.current ? readHighlight(msgsRef.current) : null)}
        >
          {!open && <p className="muted">Start a new chat, or ask your first question below.</p>}
          {open && open.messages.length > 0 && open.branches.length === 0 && (
            <p className="tip">Tip: select any part of an answer to ask about it in a side branch.</p>
          )}
          <MessageList
            messages={open?.messages ?? []}
            streaming={mainStreaming}
            branchesByMessage={branchesByMessage}
            onOpenBranch={(t) => void openBranch(t)}
            highlightable
          />
          {(loadError ?? main.error) && <p role="alert" className="error">{loadError ?? main.error}</p>}
          <div ref={endRef} />
        </div>

        <Composer
          label="Your message"
          placeholder="Type your message… (Enter to send, Shift+Enter for a new line)"
          busy={main.streaming !== null}
          onSend={(text) => void sendMain(text)}
          onStop={main.stop}
        />
      </main>

      {branch && (
        <BranchPanel
          thread={branch.thread}
          messages={branch.messages}
          streaming={sideStreaming}
          error={side.threadId === null || side.threadId === branch.thread.id ? side.error : null}
          busy={side.streaming !== null}
          onSend={(text) => void sendBranch(text)}
          onStop={side.stop}
          onRename={renameBranch}
          onClose={() => setBranch(null)}
        />
      )}

      {pending && (
        <button
          type="button"
          className="ask-float"
          style={{ top: pending.top, left: pending.left }}
          // Keep the selection while clicking.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void askAboutHighlight()}
        >
          Ask about this
        </button>
      )}
    </div>
  );
}
