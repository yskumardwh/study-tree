import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { Conversation, Thread } from "@study-tree/contracts";
import { ChatTree } from "./ChatTree.tsx";
import { BackupBox } from "./BackupBox.tsx";
import type { OutlineItem } from "./outline.ts";
import { ago, type Place } from "./places.ts";
import { Icon } from "./Icon.tsx";

/** Topics dashboard (13 Dec): four tiles. */
export const TopicsIcon = () => (
  <svg className="rev-ic" viewBox="0 0 18 18" aria-hidden="true">
    <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1.4" />
    <rect x="10" y="2.5" width="5.5" height="5.5" rx="1.4" />
    <rect x="2.5" y="10" width="5.5" height="5.5" rx="1.4" />
    <rect className="rev-leaf" x="10" y="10" width="5.5" height="5.5" rx="1.4" />
  </svg>
);

/** Phase 1a slice 1 (16 Dec): My books, an open book. */
export const BooksIcon = () => (
  <svg className="rev-ic" viewBox="0 0 18 18" aria-hidden="true">
    <path d="M9 4.6c-1.4-1-3.3-1.5-6.3-1.5v10.3c3 0 4.9.5 6.3 1.5 1.4-1 3.3-1.5 6.3-1.5V3.1c-3 0-4.9.5-6.3 1.5z" />
    <path className="rev-leaf" d="M9 4.6v10.3" />
  </svg>
);

/**
 * The sidebar as "your study tree" (UI pass 2, item 8): pick up where you left off (8a), search (8b),
 * chats with an emoji, grouped and pinnable (8c), the open chat as a trunk (8d),
 * and your study week (8e). Folded, it is a rail of emojis (8f).
 */
export interface SidebarProps {
  conversations: Conversation[];
  openId: string | null;
  outline: OutlineItem[];
  /** Nested side chats (12 Dec): side chats inside each side chat, by the parent's id. */
  nested?: Map<string, Thread[]> | undefined;
  /** Sidebar tree (12 Dec): side chats brought back, and opening the full map. */
  broughtIds?: Set<string> | undefined;
  onMap?: (() => void) | undefined;
  openBranchId: string | null;
  readingId: string | null;
  resume: { place: Place; conversation: Conversation } | null;
  /** Refine 2: one quiet line once you have moved on. */
  resumeCompact?: boolean;
  week: { days: { date: string; asked: boolean; today: boolean }[]; count: number };
  status: ReactNode;
  onNewChat: () => void;
  onSearch: () => void;
  onFold: () => void;
  onOpen: (id: string) => void;
  onResume: () => void;
  onJump: (messageId: string) => void;
  onSection: (answerId: string, index: number) => void;
  onOpenBranch: (thread: Thread) => void;
  onPin: (c: Conversation) => void;
  onEmoji: (c: Conversation, emoji: string) => void;
  /** Width in px; null on a phone, where the panel is a drawer and cannot be resized. */
  width: number | null;
  onWidth: (w: number, done: boolean) => void;
  /** Step 5 (F6): the revision page. */
  revision: { on: boolean; withPoints: number; due: number; branches: number };
  onRevision: () => void;
  /** Topics dashboard (13 Dec): the Topics page, your topics, and setting a chat's topic ("" clears it). */
  topics: { on: boolean; names: string[] };
  onTopics: () => void;
  onSetTopic: (c: Conversation, topic: string) => void;
  /** Phase 1a slice 1 (16 Dec): the My books page. */
  booksOn: boolean;
  onBooks: () => void;
  /** Personas (11 Dec): About you and your own personas. */
  onAbout: () => void;
}

const EMOJIS = [
  "📘", "📗", "📙", "📕", "📓", "🧠", "💡", "🔎", "🧪", "🧬", "⚙️", "🛠️", "☁️", "🗄️", "🔐",
  "🌐", "📊", "📈", "🧮", "🤖", "🎓", "✏️", "🗺️", "🧭", "🚀", "🐍", "☕", "🧩", "🎯", "🌱",
];
const NO_EMOJI = "📄";

/** 11 Dec: the left panel can be dragged between these widths; double-click puts it back. */
export const SIDE_MIN = 240;
export const SIDE_MAX = 420;
export const SIDE_DEFAULT = 300;
const clampSide = (w: number) => Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(w)));

/** The panel icon on the fold button (mirrored on the rail's unfold button). */
const FoldIcon = () => (
  <svg viewBox="0 0 18 18" aria-hidden="true">
    <rect x="2" y="3" width="14" height="12" rx="2.5" />
    <path d="M7 3v12M12.5 7 10.5 9l2 2" />
  </svg>
);

function groupOf(c: Conversation, now: Date): "Pinned" | "Today" | "This week" | "Earlier" {
  if (c.pinned) return "Pinned";
  const d = new Date(c.updatedAt);
  if (d.toDateString() === now.toDateString()) return "Today";
  return now.getTime() - d.getTime() < 7 * 86400000 ? "This week" : "Earlier";
}

export function Sidebar(p: SidebarProps) {
  const [picker, setPicker] = useState<string | null>(null);
  const [tagFor, setTagFor] = useState<string | null>(null);
  const [newTopic, setNewTopic] = useState("");
  const pickTopic = (c: Conversation, topic: string) => {
    setTagFor(null);
    setNewTopic("");
    p.onSetTopic(c, topic);
  };
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!picker) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !pickerRef.current?.contains(e.target as Node)) {
        if (e instanceof KeyboardEvent) e.preventDefault();
        setPicker(null);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close, true); // before the branch's Esc
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close, true);
    };
  }, [picker]);

  const resizing = useRef<{ x: number; w: number } | null>(null);
  function resizeDown(e: PointerEvent<HTMLDivElement>) {
    resizing.current = { x: e.clientX, w: p.width ?? SIDE_DEFAULT };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function resizeMove(e: PointerEvent<HTMLDivElement>) {
    const r = resizing.current;
    if (r) p.onWidth(clampSide(r.w + e.clientX - r.x), false);
  }
  function resizeUp(e: PointerEvent<HTMLDivElement>) {
    const r = resizing.current;
    resizing.current = null;
    if (r) p.onWidth(clampSide(r.w + e.clientX - r.x), true);
  }
  function resizeKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    const w = p.width ?? SIDE_DEFAULT;
    const step = e.shiftKey ? 60 : 20;
    const next = { ArrowLeft: w - step, ArrowRight: w + step, Home: SIDE_MIN, End: SIDE_MAX }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    p.onWidth(clampSide(next), true);
  }

  const now = new Date();
  const groups = (["Pinned", "Today", "This week", "Earlier"] as const)
    .map((name) => ({ name, chats: p.conversations.filter((c) => groupOf(c, now) === name) }))
    .filter((g) => g.chats.length > 0);

  return (
    <aside className="side">
      {p.width !== null && (
        <div
          className="side-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the sidebar"
          aria-valuemin={SIDE_MIN}
          aria-valuemax={SIDE_MAX}
          aria-valuenow={p.width}
          tabIndex={0}
          title="Drag to resize; double-click to reset"
          onPointerDown={resizeDown}
          onPointerMove={resizeMove}
          onPointerUp={resizeUp}
          onPointerCancel={resizeUp}
          onDoubleClick={() => p.onWidth(SIDE_DEFAULT, true)}
          onKeyDown={resizeKey}
        />
      )}
      <div className="brand">
        <span className="logo" aria-hidden="true" />
        <span className="brand-name">Study tree</span>
        <button type="button" className="fold" aria-label="Hide sidebar" title="Fold the sidebar (Ctrl+B)" onClick={p.onFold}>
          <FoldIcon />
        </button>
      </div>

      <button type="button" className="new-chat" onClick={p.onNewChat}>
        <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2v10M2 7h10" /></svg>
        New chat
      </button>

      {p.resume && p.resumeCompact && (
        <button type="button" className="resume-line" onClick={p.onResume} aria-label={`Pick up where you left off: ${p.resume.conversation.title}`}>
          <Icon name="back" />
          <span className="rl-text">Continue: {p.resume.conversation.title}</span>
        </button>
      )}
      {p.resume && !p.resumeCompact && (
        <button type="button" className="resume" onClick={p.onResume} aria-label={`Pick up where you left off: ${p.resume.conversation.title}`}>
          <small>Pick up where you left off, {ago(p.resume.place.at)}</small>
          <span className="r-title">
            <span aria-hidden="true">{p.resume.conversation.emoji ?? NO_EMOJI}</span> {p.resume.conversation.title}
          </span>
          {p.resume.place.branchTitle && <span className="r-branch">in branch: {p.resume.place.branchTitle}</span>}
          <span className="r-go" aria-hidden="true">Continue <Icon name="chevron" /></span>
        </button>
      )}

      <button type="button" className="search-btn" onClick={p.onSearch}>
        <svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="6" cy="6" r="4.2" /><path d="M9.2 9.2 12.5 12.5" /></svg>
        Search chats and questions <kbd>Ctrl K</kbd>
      </button>

      <button
        type="button"
        className={p.topics.on ? "topics-btn on" : "topics-btn"}
        aria-current={p.topics.on ? "page" : undefined}
        onClick={p.onTopics}
      >
        <TopicsIcon />
        Topics
        <span className="rev-count">{p.topics.names.length}</span>
      </button>

      <button
        type="button"
        className={p.booksOn ? "topics-btn on" : "topics-btn"}
        aria-current={p.booksOn ? "page" : undefined}
        onClick={p.onBooks}
      >
        <BooksIcon />
        My books
      </button>

      <button
        type="button"
        className={p.revision.on ? "rev-btn on" : "rev-btn"}
        aria-current={p.revision.on ? "page" : undefined}
        onClick={p.onRevision}
      >
        <RevisionIcon />
        Revision
        {/* Refine 5: "N to revise" when some are due; otherwise how many branches, in grey. */}
        <span
          className={p.revision.due > 0 ? "rev-count due" : "rev-count"}
          title={p.revision.due > 0 ? undefined : `${p.revision.branches} ${p.revision.branches === 1 ? "branch" : "branches"}, none due`}
        >
          {p.revision.due > 0 ? `${p.revision.due} to revise` : p.revision.branches}
        </span>
      </button>

      <nav aria-label="Chats">
        <h2 className="sr-only">Chats</h2>
        {p.conversations.length === 0 && <p className="muted">No chats yet. Start one with +.</p>}
        {groups.map((g) => (
          <section key={g.name} className="group">
            <h3 className="side-head">{g.name}</h3>
            <ul className="chat-list">
              {g.chats.map((c) => {
                const on = c.id === p.openId;
                return (
                  <li key={c.id} className={c.pinned ? "pinned" : undefined}>
                    <div
                      className={on ? "c-row on" : "c-row"}
                      onClick={(e) => {
                        // The whole row opens the chat (the name is the button for keyboards and screen readers).
                        if (!(e.target as HTMLElement).closest("button")) p.onOpen(c.id);
                      }}
                    >
                      <button
                        type="button"
                        className="emo"
                        aria-label={`Change the emoji of ${c.title}`}
                        title="Change the emoji"
                        onClick={() => setPicker((x) => (x === c.id ? null : c.id))}
                      >
                        {c.emoji ?? NO_EMOJI}
                      </button>
                      <button
                        type="button"
                        className={on ? "chat-link on" : "chat-link"}
                        aria-current={on ? "page" : undefined}
                        aria-expanded={on && p.outline.length > 0 ? true : undefined}
                        title={c.title}
                        onClick={() => p.onOpen(c.id)}
                      >
                        {c.title}
                      </button>
                      <span className="c-meta" aria-hidden="true">
                        {c.questionCount} {c.questionCount === 1 ? "question" : "questions"}, {c.branchAt.length}{" "}
                        {c.branchAt.length === 1 ? "branch" : "branches"}
                      </span>
                      {on && p.outline.length > 0 && p.onMap && (
                        <button type="button" className="c-map" onClick={p.onMap}>Open map</button>
                      )}
                      {(c.topic || on) && (
                        <button
                          type="button"
                          className={c.topic ? "c-topic" : "c-topic none"}
                          aria-label={c.topic ? `Topic: ${c.topic}. Change` : `Add a topic to ${c.title}`}
                          aria-expanded={tagFor === c.id}
                          title="This chat's topic"
                          onClick={() => setTagFor((x) => (x === c.id ? null : c.id))}
                        >
                          {c.topic ?? "+ topic"}
                        </button>
                      )}
                      <button
                        type="button"
                        className={c.pinned ? "pin on" : "pin"}
                        aria-label={c.pinned ? `Unpin ${c.title}` : `Pin ${c.title}`}
                        aria-pressed={c.pinned}
                        title={c.pinned ? "Unpin" : "Pin to the top"}
                        onClick={() => p.onPin(c)}
                      >
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 1h4l-.6 3.4L10 6.5H2l2.6-2.1zM6 6.5V11" /></svg>
                      </button>
                    </div>
                    {picker === c.id && (
                      <div className="emoji-pick" ref={pickerRef} role="group" aria-label="Pick an emoji">
                        {EMOJIS.map((e) => (
                          <button
                            key={e}
                            type="button"
                            aria-label={`Use ${e}`}
                            onClick={() => {
                              p.onEmoji(c, e);
                              setPicker(null);
                            }}
                          >
                            {e}
                          </button>
                        ))}
                      </div>
                    )}
                    {tagFor === c.id && (
                      <div className="topic-pick" role="dialog" aria-label={`Topic for ${c.title}`}
                        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setTagFor(null); } }}>
                        <form onSubmit={(e) => { e.preventDefault(); if (newTopic.trim()) pickTopic(c, newTopic.trim()); }}>
                          <input aria-label="New topic" placeholder="New topic…" maxLength={40} autoFocus
                            value={newTopic} onChange={(e) => setNewTopic(e.target.value)} />
                        </form>
                        {p.topics.names.filter((n) => n !== c.topic).map((n) => (
                          <button key={n} type="button" onClick={() => pickTopic(c, n)}>{n}</button>
                        ))}
                        {c.topic && <button type="button" className="tp-clear" onClick={() => pickTopic(c, "")}>No topic</button>}
                      </div>
                    )}
                    {on && (
                      <ChatTree
                        items={p.outline}
                        nested={p.nested}
                        broughtIds={p.broughtIds}
                        openBranchId={p.openBranchId}
                        readingId={p.readingId}
                        onJump={p.onJump}
                        onSection={p.onSection}
                        onOpenBranch={p.onOpenBranch}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </nav>

      <div className="week" aria-label="Your study week">
        <div className="w-days">
          {p.week.days.map((d) => (
            <span
              key={d.date}
              className={["w-day", d.asked && "asked", d.today && "today"].filter(Boolean).join(" ")}
              title={`${d.date}${d.asked ? ": studied" : ""}`}
            >
              <span className="w-box" />
              {"SMTWTFS"[new Date(`${d.date}T12:00:00`).getDay()]}
            </span>
          ))}
        </div>
        <div className="w-foot">
          <span>{p.week.count} {p.week.count === 1 ? "day" : "days"} this week</span>
          {p.status}
        </div>
      </div>
      <button type="button" className="about-btn" onClick={p.onAbout} title="Your background and your own personas">
        <Icon name="person" /> About you
      </button>
      <BackupBox />
    </aside>
  );
}

/** Stacked cards with a leaf: the revision page. */
export const RevisionIcon = () => (
  <svg className="rev-ic" viewBox="0 0 18 18" aria-hidden="true">
    <rect x="2.5" y="5" width="11" height="10" rx="2" />
    <path d="M5 2.8h8.5a2 2 0 0 1 2 2V12" />
    <path className="rev-leaf" d="M6 11.5c0-2.6 1.8-4 4.5-4 0 2.6-1.8 4-4.5 4Z" />
  </svg>
);

/** 8f: the folded sidebar. */
export function Rail(p: {
  conversations: Conversation[];
  openId: string | null;
  onUnfold: () => void;
  onNewChat: () => void;
  onSearch: () => void;
  onOpen: (id: string) => void;
  onRevision: () => void;
  revisionOn: boolean;
  onTopics: () => void;
  topicsOn: boolean;
  onBooks: () => void;
  booksOn: boolean;
}) {
  const shown = [...p.conversations.filter((c) => c.pinned), ...p.conversations.filter((c) => !c.pinned)].slice(0, 12);
  return (
    <aside className="rail">
      <button type="button" className="fold" aria-label="Show sidebar" title="Unfold the sidebar (Ctrl+B)" onClick={p.onUnfold}>
        <FoldIcon />
      </button>
      <button type="button" className="r-btn plus" aria-label="New chat" title="New chat" onClick={p.onNewChat}>+</button>
      <button type="button" className="r-btn" aria-label="Search" title="Search (Ctrl+K)" onClick={p.onSearch}>
        <svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="6" cy="6" r="4.2" /><path d="M9.2 9.2 12.5 12.5" /></svg>
      </button>
      <button type="button" className={p.topicsOn ? "r-btn on" : "r-btn"} aria-label="Topics" title="Topics" onClick={p.onTopics}>
        <TopicsIcon />
      </button>
      <button type="button" className={p.booksOn ? "r-btn on" : "r-btn"} aria-label="My books" title="My books" onClick={p.onBooks}>
        <BooksIcon />
      </button>
      <button
        type="button"
        className={p.revisionOn ? "r-btn on" : "r-btn"}
        aria-label="Revision"
        title="Revision"
        onClick={p.onRevision}
      >
        <RevisionIcon />
      </button>
      <nav aria-label="Chat shortcuts" className="r-chats">
        {shown.map((c) => (
          <button
            key={c.id}
            type="button"
            className={c.id === p.openId ? "r-btn on" : "r-btn"}
            aria-label={c.title}
            aria-current={c.id === p.openId ? "page" : undefined}
            title={c.title}
            onClick={() => p.onOpen(c.id)}
          >
            {c.emoji ?? NO_EMOJI}
          </button>
        ))}
      </nav>
    </aside>
  );
}
