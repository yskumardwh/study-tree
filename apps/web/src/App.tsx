import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { DRAW_IT_QUESTION, type Conversation, type HealthResponse, type Message, type SendMessageBody, type Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { BranchPanel } from "./BranchPanel.tsx";
import { ChatMap } from "./ChatMap.tsx";
import { ChatTree } from "./ChatTree.tsx";
import { applyMarks, clearMarks, flashRange, markAt, type Mark } from "./marks.ts";
import { buildOutline, visibleOutline } from "./outline.ts";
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
const SIDE_HIDDEN = "study-tree:sidebar-hidden";
/** Item 10: below this width a branch hides the sidebar while it is open, to give the chat room. */
const ROOMY = 1360;

/** "claude-sonnet-5-5" → "Claude Sonnet 5.5" (item 8). */
export function modelName(health: HealthResponse): string {
  if (health.provider === "fake") return "Fake answers (no AI)";
  if (!health.model) return health.provider;
  const parts = health.model.split("-");
  const words = parts.filter((p) => !/^\d+$/.test(p)).map((p) => p[0]!.toUpperCase() + p.slice(1));
  const version = parts.filter((p) => /^\d+$/.test(p) && p.length < 4).join(".");
  return [...words, version].filter(Boolean).join(" ");
}

export function App() {
  const [health, setHealth] = useState<Health>({ kind: "checking" });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [branch, setBranch] = useState<OpenBranch | null>(null);
  const [pending, setPending] = useState<PendingHighlight | null>(null);
  const [view, setView] = useState<"chat" | "map">("chat");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [markHover, setMarkHover] = useState<string | null>(null);
  const [sideHidden, setSideHidden] = useState(() => localStorage.getItem(SIDE_HIDDEN) === "1");
  const [renaming, setRenaming] = useState<string | null>(null);
  const streams = useStreams();
  // Errors from actions that are not a stream (e.g. creating a branch).
  const [actionError, setActionError] = useState<string | null>(null);
  const msgsRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const marksRef = useRef<Mark[]>([]);
  // The sidebar was hidden by a branch opening (not by the learner): it comes back when the branch closes.
  const autoHidden = useRef(false);
  // Every switch of chat (or branch) gets a number; a slow load that finishes after a newer switch is ignored.
  const navSeq = useRef(0);
  const branchSeq = useRef(0);
  const creatingRef = useRef<Promise<Open> | null>(null);

  const refreshList = useCallback(async () => {
    const { conversations } = await api.listConversations();
    setConversations(conversations);
    return conversations;
  }, []);

  const showSidebar = useCallback((show: boolean) => {
    autoHidden.current = false;
    setSideHidden(!show);
    localStorage.setItem(SIDE_HIDDEN, show ? "0" : "1");
  }, []);

  const closeBranch = useCallback(() => {
    branchSeq.current += 1;
    setBranch(null);
    if (autoHidden.current) {
      autoHidden.current = false;
      setSideHidden(false);
    }
  }, []);

  const openConversation = useCallback(async (id: string) => {
    const seq = ++navSeq.current;
    setLoadError(null);
    setActionError(null);
    closeBranch();
    setPending(null);
    setRenaming(null);
    const detail = await api.getConversation(id);
    if (seq !== navSeq.current) return;
    setOpen(detail);
    localStorage.setItem(LAST_CHAT, id);
  }, [closeBranch]);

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

  // Item 10: Esc closes the branch (but not while a dialog or the rename box has it).
  useEffect(() => {
    if (!branch) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      closeBranch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [branch, closeBranch]);

  // Fix 3: mark the text every branch came from.
  useEffect(() => {
    if (view !== "chat" || !msgsRef.current || !open) {
      marksRef.current = [];
      clearMarks();
      return;
    }
    marksRef.current = applyMarks(msgsRef.current, open.branches);
  }, [open, view, mainStreaming, sideHidden, branch === null]);
  useEffect(() => clearMarks, []);

  const fullOutline = useMemo(() => buildOutline(open?.messages ?? [], open?.branches ?? []), [open?.messages, open?.branches]);
  const outline = useMemo(() => visibleOutline(fullOutline), [fullOutline]);

  const branchesByMessage = useMemo(() => {
    const map = new Map<string, Thread[]>();
    for (const b of open?.branches ?? []) {
      if (!b.anchor) continue;
      map.set(b.anchor.messageId, [...(map.get(b.anchor.messageId) ?? []), b]);
    }
    return map;
  }, [open?.branches]);

  /** Item 11: the question number a branch came from. */
  const branchFrom = useMemo(() => {
    const id = branch?.thread.anchor?.messageId;
    return fullOutline.find((it) => it.answer?.id === id)?.number ?? null;
  }, [fullOutline, branch?.thread.anchor?.messageId]);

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
    closeBranch();
    setPending(null);
    setRenaming(null);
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

  /** Item 10: on a laptop-size window a branch takes the sidebar's room while it is open. */
  function showBranch(b: OpenBranch) {
    setBranch(b);
    if (!sideHidden && window.innerWidth < ROOMY) {
      autoHidden.current = true;
      setSideHidden(true);
    }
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
      if (seq === branchSeq.current) showBranch({ thread, messages: [] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  async function openBranch(t: Thread) {
    const seq = ++branchSeq.current;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    const detail = await api.getThread(t.id);
    if (seq === branchSeq.current) showBranch(detail);
  }

  async function renameBranch(title: string) {
    if (!branch) return;
    const { thread } = await api.renameThread(branch.thread.id, title);
    replaceBranchThread(thread);
  }

  async function saveChatName(e: FormEvent) {
    e.preventDefault();
    const title = renaming?.trim();
    if (!open || !title) return;
    try {
      const { conversation } = await api.renameConversation(open.conversation.id, title);
      setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
      setRenaming(null);
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  function flashElement(el: HTMLElement) {
    el.classList.remove("flash");
    void el.offsetWidth; // restart the animation
    el.classList.add("flash");
  }

  /** From the tree or the map: show that question in the chat. */
  function jumpTo(messageId: string) {
    setView("chat");
    requestAnimationFrame(() => {
      const el = document.getElementById(`msg-${messageId}`);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      flashElement(el);
    });
  }

  /** Item 11: from a branch back to the words it came from; they light up for a moment. */
  function showBranchSource() {
    if (!branch) return;
    const id = branch.thread.id;
    setView("chat");
    window.setTimeout(() => {
      const mark = marksRef.current.find((m) => m.branch.id === id);
      if (mark) {
        mark.range.startContainer.parentElement?.scrollIntoView({ block: "center" });
        flashRange(mark.range);
      } else if (branch.thread.anchor) {
        jumpTo(branch.thread.anchor.messageId);
      }
    }, 60);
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
  const empty = !open || open.messages.length === 0;
  const shellClass = ["shell", sideHidden && "no-side", branch && "with-branch"].filter(Boolean).join(" ");

  return (
    <div className={shellClass}>
      {!sideHidden && (
        <aside className="side">
          <div className="brand">
            <span className="logo" aria-hidden="true" />
            <span className="brand-name">Study tree</span>
            <button type="button" className="icon" aria-label="Hide sidebar" title="Hide sidebar" onClick={() => showSidebar(false)}>
              «
            </button>
          </div>
          <button type="button" className="newchat" onClick={() => void newChat()}>
            New chat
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
          <p
            role="status"
            className={`status ${health.kind}`}
            title={health.kind === "ok" ? `Server ok: ${health.health.provider} provider${health.health.model ? `, ${health.health.model}` : ""}` : undefined}
          >
            <span className="dot" aria-hidden="true" />
            {health.kind === "checking" && "Connecting…"}
            {health.kind === "ok" && modelName(health.health)}
            {health.kind === "down" && "Can't reach the server. Is pnpm dev running?"}
          </p>
        </aside>
      )}

      <main className="main">
        <header className="head">
          {sideHidden && (
            <button type="button" className="icon menu" aria-label="Show sidebar" title="Show sidebar" onClick={() => showSidebar(true)}>
              ☰
            </button>
          )}
          <div className="head-title">
            {renaming !== null ? (
              <form className="rename" onSubmit={(e) => void saveChatName(e)}>
                <input
                  aria-label="Chat title"
                  value={renaming}
                  maxLength={120}
                  autoFocus
                  onChange={(e) => setRenaming(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(null);
                    }
                  }}
                />
                <button type="submit">Save</button>
              </form>
            ) : (
              <>
                <h1>{open?.conversation.title ?? "Study tree"}</h1>
                {open && (
                  <button type="button" className="icon" aria-label="Rename chat" title="Rename chat" onClick={() => setRenaming(open.conversation.title)}>
                    ✎
                  </button>
                )}
                {open && questions > 0 && (
                  <span className="head-meta">
                    {questions} {questions === 1 ? "question" : "questions"}, {branchCount}{" "}
                    {branchCount === 1 ? "branch" : "branches"}
                  </span>
                )}
              </>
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
                {empty && mainStreaming === null && (
                  <p className="empty">
                    Ask your first question. Then select any part of an answer to ask about it on the side.
                  </p>
                )}
                <MessageList
                  messages={open?.messages ?? []}
                  streaming={mainStreaming}
                  branchesByMessage={branchesByMessage}
                  onOpenBranch={(t) => void openBranch(t)}
                  onRetry={(m) => void sendMain({ retryMessageId: m.id })}
                  onDrawIt={() => void sendMain({ content: DRAW_IT_QUESTION })}
                  highlightable
                />
                {mainError && <p role="alert" className="error">{mainError}</p>}
                <div ref={endRef} />
              </div>
            </div>

            <Composer
              label="Your message"
              placeholder="Ask a question"
              hint
              busy={mainStreaming !== null}
              onSend={(text) => void sendMain({ content: text })}
              onStop={() => open && streams.stop(open.mainThread.id)}
            />
          </>
        )}
      </main>

      {branch && <div className="shade" aria-hidden="true" onClick={closeBranch} />}
      {branch && (
        <BranchPanel
          thread={branch.thread}
          messages={branch.messages}
          streaming={sideStreaming}
          error={streams.errorOf(branch.thread.id)}
          busy={sideStreaming !== null}
          fromNumber={branchFrom}
          onShowSource={showBranchSource}
          onSend={(text) => void sendBranch({ content: text })}
          onRetry={(m) => void sendBranch({ retryMessageId: m.id })}
          onStop={() => streams.stop(branch.thread.id)}
          onRename={renameBranch}
          onClose={closeBranch}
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
