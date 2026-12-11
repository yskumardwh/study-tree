import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Conversation, HealthResponse, Message, SendMessageBody, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { BranchPanel } from "./BranchPanel.tsx";
import { ChatMap } from "./ChatMap.tsx";
import { ChatTree } from "./ChatTree.tsx";
import { applyMarks, clearMarks, markAt, type Mark } from "./marks.ts";
import { buildOutline } from "./outline.ts";
import { Composer, MessageList } from "./parts.tsx";
import { readHighlight, type PendingHighlight } from "./selection.ts";
import { useStreams, withMessage } from "./useStreamer.ts";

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
  const [view, setView] = useState<"chat" | "map">("chat");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [markHover, setMarkHover] = useState<string | null>(null);
  const streams = useStreams();
  // Errors from actions that are not a stream (e.g. creating a branch).
  const [actionError, setActionError] = useState<string | null>(null);
  const msgsRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const marksRef = useRef<Mark[]>([]);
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
    setActionError(null);
    setBranch(null);
    setPending(null);
    const detail = await api.getConversation(id);
    if (seq !== navSeq.current) return;
    setOpen(detail);
    localStorage.setItem(LAST_CHAT, id);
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
        const last = localStorage.getItem(LAST_CHAT);
        const pick = list.find((c) => c.id === last) ?? list[0];
        if (pick) void openConversation(pick.id);
      })
      .catch(() => setLoadError("Could not load your chats. Is the server running?"));
  }, [refreshList, openConversation]);

  const mainStreaming = streams.streamingOf(open?.mainThread.id);
  const sideStreaming = streams.streamingOf(branch?.thread.id);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [open?.messages.length, mainStreaming]);

  // Highlight to ask (F2): watch the selection inside the main chat's answers.
  useEffect(() => {
    const onChange = () => setPending(msgsRef.current ? readHighlight(msgsRef.current) : null);
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  // Fix 3: mark the text every branch came from.
  useEffect(() => {
    if (view !== "chat" || !msgsRef.current || !open) {
      marksRef.current = [];
      clearMarks();
      return;
    }
    marksRef.current = applyMarks(msgsRef.current, open.branches);
  }, [open, view, mainStreaming]);
  useEffect(() => clearMarks, []);

  const outline = useMemo(() => buildOutline(open?.messages ?? [], open?.branches ?? []), [open?.messages, open?.branches]);

  const branchesByMessage = useMemo(() => {
    const map = new Map<string, Thread[]>();
    for (const b of open?.branches ?? []) {
      if (!b.anchor) continue;
      map.set(b.anchor.messageId, [...(map.get(b.anchor.messageId) ?? []), b]);
    }
    return map;
  }, [open?.branches]);

  /** Fix 3: a new selection that overlaps a branch's highlight offers that branch. */
  const existingForPending = useMemo(() => {
    if (!pending) return null;
    return (open?.branches ?? []).find((b) => {
      const a = b.anchor;
      return a && a.messageId === pending.messageId && pending.start < a.end && a.start < pending.end;
    }) ?? null;
  }, [pending, open?.branches]);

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
    setView("chat");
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

  async function sendMain(body: SendMessageBody) {
    const target = creatingRef.current ? await creatingRef.current : open ?? (await startChat());
    const tid = target.mainThread.id;
    const mine = (o: Open | null) => o !== null && o.mainThread.id === tid;
    await streams.run(tid, body, {
      onUser: (m) => setOpen((o) => (o && mine(o) ? { ...o, messages: withMessage(o.messages, m) } : o)),
      onAnswer: (m, conversation) =>
        setOpen((o) =>
          o && mine(o) ? { ...o, conversation: conversation ?? o.conversation, messages: withMessage(o.messages, m) } : o,
        ),
    });
    await refreshList();
  }

  function replaceBranchThread(t: Thread) {
    setOpen((o) => (o ? { ...o, branches: o.branches.map((b) => (b.id === t.id ? t : b)) } : o));
    setBranch((b) => (b && b.thread.id === t.id ? { ...b, thread: t } : b));
  }

  async function sendBranch(body: SendMessageBody) {
    if (!branch) return;
    const tid = branch.thread.id;
    await streams.run(tid, body, {
      onUser: (m, t) => {
        setBranch((b) => (b && b.thread.id === tid ? { thread: t, messages: withMessage(b.messages, m) } : b));
        replaceBranchThread(t);
      },
      onAnswer: (m) =>
        setBranch((b) => (b && b.thread.id === tid ? { ...b, messages: withMessage(b.messages, m) } : b)),
    });
    await refreshList();
  }

  async function askAboutHighlight() {
    if (!pending || !open) return;
    const { messageId, start, end, quote } = pending;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    const seq = ++branchSeq.current;
    setActionError(null);
    try {
      const { thread } = await api.createBranch(open.mainThread.id, { messageId, start, end, quote });
      setOpen((o) => (o && o.mainThread.id === thread.parentThreadId ? { ...o, branches: [...o.branches, thread] } : o));
      if (seq === branchSeq.current) setBranch({ thread, messages: [] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  async function openBranch(t: Thread) {
    const seq = ++branchSeq.current;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    const detail = await api.getThread(t.id);
    if (seq === branchSeq.current) setBranch(detail);
  }

  async function renameBranch(title: string) {
    if (!branch) return;
    const { thread } = await api.renameThread(branch.thread.id, title);
    replaceBranchThread(thread);
  }

  /** From the tree or the map: show that question in the chat. */
  function jumpTo(messageId: string) {
    setView("chat");
    requestAnimationFrame(() => {
      const el = document.getElementById(`msg-${messageId}`);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      el.classList.remove("flash");
      void el.offsetWidth; // restart the animation
      el.classList.add("flash");
    });
  }

  function onMsgsClick(e: MouseEvent<HTMLDivElement>) {
    if (!window.getSelection()?.isCollapsed) return; // the learner is selecting, not clicking a mark
    const hit = markAt(marksRef.current, e.clientX, e.clientY);
    if (hit) void openBranch(hit.branch);
  }

  function onMsgsMove(e: MouseEvent<HTMLDivElement>) {
    const hit = marksRef.current.length ? markAt(marksRef.current, e.clientX, e.clientY) : null;
    const title = hit ? hit.branch.title : null;
    if (title !== markHover) setMarkHover(title);
  }

  const mainError = loadError ?? actionError ?? streams.errorOf(open?.mainThread.id);
  const questions = outline.length;
  const branchCount = open?.branches.length ?? 0;

  return (
    <div className={branch ? "shell with-branch" : "shell"}>
      <aside className="side">
        <div className="brand">
          <span className="logo" aria-hidden="true" />
          Study tree
        </div>
        <button type="button" className="newchat" onClick={() => void newChat()}>
          + New chat
        </button>
        <nav aria-label="Chats">
          <h2 className="side-head">Chats</h2>
          {conversations.length === 0 && <p className="muted">No chats yet.</p>}
          <ul className="chat-list">
            {conversations.map((c) => {
              const on = c.id === open?.conversation.id;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    className={on ? "chat-link on" : "chat-link"}
                    aria-current={on ? "page" : undefined}
                    aria-expanded={on && outline.length > 0 ? true : undefined}
                    onClick={() => void openConversation(c.id)}
                  >
                    {c.title}
                  </button>
                  {on && (
                    <ChatTree
                      items={outline}
                      openBranchId={branch?.thread.id ?? null}
                      onJump={jumpTo}
                      onOpenBranch={(t) => void openBranch(t)}
                    />
                  )}
                </li>
              );
            })}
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
          <div className="head-title">
            <h1>{open?.conversation.title ?? "Study tree"}</h1>
            {open && questions > 0 && (
              <span className="head-meta">
                {questions} {questions === 1 ? "question" : "questions"} · {branchCount}{" "}
                {branchCount === 1 ? "branch" : "branches"}
              </span>
            )}
          </div>
          {open && (
            <div className="view-toggle" role="group" aria-label="View">
              <button type="button" aria-pressed={view === "chat"} onClick={() => setView("chat")}>Chat</button>
              <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>Map</button>
            </div>
          )}
        </header>

        {view === "map" && open ? (
          <ChatMap
            items={outline}
            openBranchId={branch?.thread.id ?? null}
            onJump={jumpTo}
            onOpenBranch={(t) => void openBranch(t)}
          />
        ) : (
          <>
            <div
              className={markHover ? "msgs on-mark" : "msgs"}
              aria-live="polite"
              ref={msgsRef}
              title={markHover ? `Open branch: ${markHover}` : undefined}
              onScroll={() => setPending(msgsRef.current ? readHighlight(msgsRef.current) : null)}
              onClick={onMsgsClick}
              onMouseMove={onMsgsMove}
            >
              <div className="col">
                {!open && <p className="muted">Start a new chat, or ask your first question below.</p>}
                {open && open.messages.length > 0 && open.branches.length === 0 && (
                  <p className="tip">Tip: select any part of an answer to ask about it in a side branch.</p>
                )}
                <MessageList
                  messages={open?.messages ?? []}
                  streaming={mainStreaming}
                  branchesByMessage={branchesByMessage}
                  onOpenBranch={(t) => void openBranch(t)}
                  onRetry={(m) => void sendMain({ retryMessageId: m.id })}
                  highlightable
                />
                {mainError && <p role="alert" className="error">{mainError}</p>}
                <div ref={endRef} />
              </div>
            </div>

            <Composer
              label="Your message"
              placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)"
              busy={mainStreaming !== null}
              onSend={(text) => void sendMain({ content: text })}
              onStop={() => open && streams.stop(open.mainThread.id)}
            />
          </>
        )}
      </main>

      {branch && (
        <BranchPanel
          thread={branch.thread}
          messages={branch.messages}
          streaming={sideStreaming}
          error={streams.errorOf(branch.thread.id)}
          busy={sideStreaming !== null}
          onSend={(text) => void sendBranch({ content: text })}
          onRetry={(m) => void sendBranch({ retryMessageId: m.id })}
          onStop={() => streams.stop(branch.thread.id)}
          onRename={renameBranch}
          onClose={() => setBranch(null)}
        />
      )}

      {pending && (
        <div className="ask-float" style={{ top: pending.top, left: pending.left }}>
          {existingForPending && (
            <button
              type="button"
              className="ghost"
              // Keep the selection while clicking.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void openBranch(existingForPending)}
            >
              Open existing branch
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void askAboutHighlight()}
          >
            Ask about this
          </button>
        </div>
      )}
    </div>
  );
}
