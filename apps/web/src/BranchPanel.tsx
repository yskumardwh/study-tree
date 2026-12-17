import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { branchName } from "./names.ts";
import { DRAW_IT_QUESTION, MAX_BRANCH_DEPTH, type KeyPoints, type Message, type RunningNote, type Note, type RedoHow, type SourceVersion, type Thread } from "@study-tree/contracts";
import { BringBackBox } from "./notes.tsx";
import { levelColour } from "./nesting.ts";
import { KeyPointsCard } from "./KeyPointsCard.tsx";
import { RunningNoteBar } from "./RunningNoteBar.tsx";
import { Composer, MessageList } from "./parts.tsx";
import { Icon } from "./Icon.tsx";

/**
 * F2: a branch opens beside the main chat, which stays visible.
 * It starts with the highlighted quote; its title is the learner's first question (F3), and can be edited.
 * Item 11 (UX review): it says which question it came from, and takes you there.
 * UI pass 2: its left edge can be dragged (item 7); on a phone it fills the screen with "Back to the chat" (item 6).
 */
const WIDTH_KEY = "study-tree:branch-width";
const MIN_W = 300;
const maxW = () => Math.max(MIN_W, Math.round(window.innerWidth * 0.6));
const clampW = (w: number) => Math.min(maxW(), Math.max(MIN_W, Math.round(w)));

export function savedBranchWidth(): number | null {
  const n = Number(localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(n) && n >= MIN_W ? n : null;
}

export function BranchPanel(props: {
  thread: Thread;
  messages: Message[];
  streaming: string | null;
  /** Long chats (13 Dec). */
  looking?: number[];
  searching?: string[];
  runningNote?: RunningNote | null | undefined;
  onRunningNote?: (note: RunningNote) => void;
  error: string | null;
  busy: boolean;
  /** Number of the main-chat question whose answer the branch came from. */
  fromNumber: number | null;
  onShowSource: () => void;
  /** Level 1's back: to the main chat, where the words light up. */
  onBackToMain: () => void;
  onSend: (text: string) => void;
  onRetry: (message: Message) => void;
  /** Answer again (13 Dec), in a side chat too. */
  onRedo?: (question: Message, content?: string, how?: RedoHow, better?: boolean) => void;
  onShowVersion?: (answer: Message, n: number) => void;
  onDeleteVersion?: (answer: Message, n: number) => void;
  /** 13 Dec: the side chat started on another version of its answer than the one shown. */
  source?: SourceVersion | null;
  onShowStartVersion?: (s: SourceVersion) => void;
  onStop: () => void;
  onRename: (title: string) => Promise<void>;
  onClose: () => void;
  /** Item 7: the panel's width in px (null: the layout's default). */
  width: number | null;
  onWidth: (w: number) => void;
  /** Step 5 (F5). */
  keyPoints: KeyPoints | null;
  onKeyPoints: (keyPoints: KeyPoints, thread: Thread) => void;
  /** B: start "Test me" at once (opened from Revision). */
  autoQuiz?: boolean;
  onThread: (thread: Thread) => void;
  /** Side-space A: on a wide screen the branch is a card in the margin, placed here (window coordinates). */
  card?: { left: number; top: number; width: number; height: number } | null;
  /** 2b: every branch made from the same words (this one included), shown as tabs. */
  siblings: Thread[];
  onPickSibling: (t: Thread) => void;
  onAskAnother: () => void;
  /** Nested side chats (12 Dec): the side chats from level 1 down to this one (this one last). */
  trail?: Thread[];
  /** Go to a side chat up the trail, or (null) back to the main chat. */
  onGoTo?: (t: Thread | null) => void;
  /** The box with this side chat's answers: App reads selections and paints marks in it. */
  onBox?: (el: HTMLDivElement | null) => void;
  /** A click in the answers (it may be on a mark). */
  onMsgsClick?: (e: MouseEvent<HTMLDivElement>) => void;
  /** Side chats made from each answer here, shown as leaf chips under it (as in the main chat). */
  branchesByMessage?: Map<string, Thread[]>;
  onOpenBranch?: (t: Thread) => void;
  /** Bring back (12 Dec): this side chat's note, if it was brought back already. */
  brought?: Note | null;
  onBringBack?: (body: string) => Promise<void>;
  onDraft?: () => Promise<string>;
  /** Notes brought back into this side chat from the ones inside it, and how to open those. */
  broughtByMessage?: Map<string, Note[]>;
  openThread?: (threadId: string) => (() => void) | undefined;
  onEditNote?: (note: Note, body: string) => Promise<void>;
  onDeleteNote?: (note: Note) => Promise<void>;
  saw?: Parameters<typeof MessageList>[0]["saw"];
}) {
  const { thread } = props;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(thread.title);
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const isNew = props.messages.length === 0;
  const trail = props.trail && props.trail.length > 0 ? props.trail : [thread];
  const level = trail.length;
  const above = trail.slice(0, -1);
  const deepest = level >= MAX_BRANCH_DEPTH;
  // Side chat polish: the quote shows 2 lines until clicked; the ⋯ menu holds Rename, Ask another and Show the words.
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bringing, setBringing] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setQuoteOpen(false);
    setMenuOpen(false);
    setBringing(false);
  }, [thread.id]);
  // Bring back goes one level up: to the main chat from level 1, else to the side chat this one came from.
  const bringTarget = level > 1 && above.at(-1) ? `“${branchName(above.at(-1)!)}”` : "the main chat";
  const canBring = props.onBringBack !== undefined && props.streaming === null &&
    props.messages.some((m) => m.role === "assistant" && m.status === "complete" && !m.id.startsWith("local-"));
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault(); // Esc closes the menu, not the side chat
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    setTitle(thread.title);
    setEditing(false);
  }, [thread.id, thread.title]);

  // A brand-new branch is ready for the question straight away.
  useEffect(() => {
    if (isNew) inputRef.current?.focus();
  }, [thread.id, isNew]);

  // Refine 9: open (and after each new question) with your latest question at the top, so the answer reads from its start.
  // Only the card scrolls, never the chat behind it.
  const msgsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const box = msgsRef.current;
    if (!box) return;
    const qs = box.querySelectorAll<HTMLElement>("article.msg.user");
    const last = qs[qs.length - 1];
    if (!last) {
      box.scrollTop = box.scrollHeight;
      return;
    }
    box.scrollTop += last.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  }, [thread.id, props.messages.length]);

  const dragging = useRef(false);
  const panelRef = useRef<HTMLElement | null>(null);
  function startDrag(e: PointerEvent<HTMLDivElement>) {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    props.onWidth(clampW(window.innerWidth - e.clientX));
  }
  function endDrag() {
    if (!dragging.current) return;
    dragging.current = false;
    const w = panelRef.current?.getBoundingClientRect().width;
    if (w) localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
  }
  function keyResize(e: KeyboardEvent<HTMLDivElement>) {
    const now = panelRef.current?.getBoundingClientRect().width ?? MIN_W;
    const step = e.shiftKey ? 80 : 24;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = now + step;
    else if (e.key === "ArrowRight") next = now - step;
    else if (e.key === "Home") next = maxW();
    else if (e.key === "End") next = MIN_W;
    if (next === null) return;
    e.preventDefault();
    const w = clampW(next);
    props.onWidth(w);
    localStorage.setItem(WIDTH_KEY, String(w));
  }

  async function saveTitle(e: FormEvent) {
    e.preventDefault();
    const next = title.trim();
    if (!next) return;
    try {
      await props.onRename(next);
      setRenameError(null);
      setEditing(false);
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <aside
      className={["branch", props.card && "as-card", level > 1 && "nested"].filter(Boolean).join(" ")}
      aria-label="Branch"
      data-level={level}
      data-thread-id={thread.id}
      ref={panelRef}
      style={{
        ...(props.card ? { left: props.card.left, top: props.card.top, width: props.card.width, height: props.card.height } : {}),
        "--lc": levelColour(level),
        "--edges": above.length,
      } as CSSProperties}
    >
      {/* Stacked pages: the side chats above this one are coloured page edges (a laptop) or bars on top (a phone). */}
      {above.length > 0 && (
        <nav className="b-stack" aria-label="Side chats above this one">
          {above.map((t, i) => (
            <button
              key={t.id}
              type="button"
              className="b-edge"
              style={{ "--lc": levelColour(i + 1) } as CSSProperties}
              title={`Back to level ${i + 1}: ${branchName(t)}`}
              aria-label={`Back to level ${i + 1}: ${branchName(t)}`}
              onClick={() => props.onGoTo?.(t)}
            >
              <span>{branchName(t)}</span>
            </button>
          ))}
        </nav>
      )}
      <div
        className="resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the branch"
        aria-valuemin={MIN_W}
        aria-valuemax={maxW()}
        aria-valuenow={props.width ?? undefined}
        tabIndex={0}
        title="Drag to resize (or use the arrow keys)"
        onPointerDown={startDrag}
        onPointerMove={drag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={keyResize}
      />
      <button type="button" className="back" onClick={props.onClose}><Icon name="back" /> Back to the chat</button>
      {/* Refine 8: tabs only when two or more branches hang on the same words; otherwise Ask another sits in the header. */}
      {props.siblings.length > 1 && (
      <nav className="b-tabs" aria-label="Branches from these words">
        {props.siblings.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={s.id === thread.id ? "page" : undefined}
              className={s.id === thread.id ? "on" : undefined}
              onClick={() => s.id !== thread.id && props.onPickSibling(s)}
            >
              {branchName(s)}
            </button>
          ))}
        <button type="button" className="add" onClick={props.onAskAnother} title="Start another branch on the same words">
          + Ask another
        </button>
      </nav>
      )}
      <header className="branch-head">
        {/* Side chat polish (12 Dec): row 1 is the way back, and always says where it goes. */}
        <button
          type="button"
          className="b-back"
          title={level > 1 ? `Back to level ${level - 1} (Esc)` : "Back to the words in the main chat"}
          onClick={() => (level > 1 ? props.onGoTo?.(above.at(-1) ?? null) : props.onBackToMain())}
        >
          <Icon name="back" />
          <span>{level > 1 ? branchName(above.at(-1)!) : props.fromNumber !== null ? `Question ${props.fromNumber}` : "Main chat"}</span>
        </button>
        <div className="branch-title">
          {editing ? (
            <form className="rename" onSubmit={(e) => void saveTitle(e)}>
              <input
                aria-label="Branch title"
                value={title}
                maxLength={120}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault(); // Esc here cancels the rename, it does not close the branch
                    setEditing(false);
                  }
                }}
              />
              <button type="submit">Save</button>
            </form>
          ) : (
            <h2>{branchName(thread)}</h2>
          )}
          <div className="b-more-wrap" ref={menuRef}>
            <button
              type="button"
              className="icon"
              aria-label="More"
              title="More"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              <Icon name="more" />
            </button>
            {menuOpen && (
              <div className="b-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setEditing(true); }}>Rename branch</button>
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); props.onAskAnother(); }}>Ask another about these words</button>
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); props.onShowSource(); }}>Show the words in the main chat</button>
                {canBring && (
                  <button type="button" role="menuitem" className="b-menu-bring" onClick={() => { setMenuOpen(false); setBringing(true); }}>
                    {props.brought ? "Bring back again" : `Bring back to ${level > 1 ? "level " + (level - 1) : "main"}`}
                  </button>
                )}
              </div>
            )}
          </div>
          <button type="button" className="icon" aria-label="Close branch" title="Close branch" onClick={props.onClose}>
            <Icon name="close" />
          </button>
        </div>
        {/* The words you highlighted, once: 2 lines, click to read all of it. */}
        <figure className={["quote", "b-quote", quoteOpen && "open"].filter(Boolean).join(" ")}>
          <figcaption className="sr-only">You highlighted</figcaption>
          <button type="button" className="b-quote-btn" title={quoteOpen ? "Show less" : "Read all of it"} aria-expanded={quoteOpen} onClick={() => setQuoteOpen(!quoteOpen)}>
            <blockquote>{thread.anchor?.quote}</blockquote>
          </button>
        </figure>
        {above.length > 0 && (
          <details className="b-how">
            <summary>How you got here ({above.length})</summary>
            <ol>
              {above.map((t, i) => (
                <li key={t.id}>
                  <button
                    type="button"
                    style={{ "--lc": levelColour(i + 1) } as CSSProperties}
                    title={`Back to level ${i + 1}: ${branchName(t)}`}
                    onClick={() => props.onGoTo?.(t)}
                  >
                    <small>{i === 0 ? (props.fromNumber !== null ? `Question ${props.fromNumber}, main chat` : "Main chat") : `Level ${i}: ${branchName(above[i - 1]!)}`}</small>
                    “{t.anchor?.quote.replace(/\s+/g, " ")}”
                  </button>
                </li>
              ))}
            </ol>
          </details>
        )}
      </header>
      {renameError && <p role="alert" className="error">{renameError}</p>}

      <div
        className="msgs"
        aria-live="polite"
        ref={(el) => {
          msgsRef.current = el;
          props.onBox?.(el);
        }}
        onClick={props.onMsgsClick}
      >
        {isNew && props.streaming === null && (
          <p className="empty">Ask about the highlighted part. The branch is named after your question.</p>
        )}
        {props.source && (
          <p className="from-version" role="note">
            {props.source.exists ? (
              <>
                Started on version {props.source.started} of this answer.{" "}
                <button type="button" onClick={() => props.onShowStartVersion?.(props.source!)}>Show version {props.source.started}</button>
              </>
            ) : (
              <>Started on a version you deleted. It now uses the version shown.</>
            )}
          </p>
        )}
        {deepest && !isNew && (
          <p className="deepest">This is the deepest level ({MAX_BRANCH_DEPTH}). Side chats can't go further from here.</p>
        )}
        {props.runningNote && props.onRunningNote && (
          <RunningNoteBar threadId={thread.id} note={props.runningNote} onChange={props.onRunningNote} />
        )}
        <MessageList
          highlightAnswers={!deepest}
          {...(props.looking ? { looking: props.looking } : {})}
          {...(props.searching ? { searching: props.searching } : {})}
          {...(props.branchesByMessage ? { branchesByMessage: props.branchesByMessage } : {})}
          {...(props.onOpenBranch ? { onOpenBranch: props.onOpenBranch } : {})}
          messages={props.messages}
          streaming={props.streaming}
          onRetry={props.onRetry}
          {...(props.onRedo ? { onRedo: props.onRedo } : {})}
          {...(props.onShowVersion ? { onShowVersion: props.onShowVersion } : {})}
          {...(props.onDeleteVersion ? { onDeleteVersion: props.onDeleteVersion } : {})}
          onDrawIt={() => props.onSend(DRAW_IT_QUESTION)}
          {...(props.broughtByMessage ? { broughtByMessage: props.broughtByMessage } : {})}
          {...(props.openThread ? { openThread: props.openThread } : {})}
          {...(props.onEditNote ? { onEditNote: props.onEditNote } : {})}
          {...(props.onDeleteNote ? { onDeleteNote: props.onDeleteNote } : {})}
          {...(props.saw ? { saw: props.saw } : {})}
        />
        {canBring && !bringing && (
          props.brought ? (
            <p className="bb-done">
              ✓ Brought back to {bringTarget}.{" "}
              <button type="button" onClick={() => setBringing(true)}>Bring back again</button>
            </p>
          ) : (
            <p className="bb-nudge">
              Got it?{" "}
              <button type="button" onClick={() => setBringing(true)}>Bring it back to {bringTarget}</button>
            </p>
          )
        )}
        {bringing && props.onBringBack && props.onDraft && (
          <BringBackBox
            initial={props.brought?.body ?? ""}
            target={bringTarget}
            onDraft={props.onDraft}
            onSave={async (body) => {
              await props.onBringBack!(body);
              setBringing(false);
            }}
            onCancel={() => setBringing(false)}
          />
        )}
        {props.error && <p role="alert" className="error">{props.error}</p>}
        {!isNew && (
          <KeyPointsCard
            thread={thread}
            keyPoints={props.keyPoints}
            lastMessageId={props.messages.filter((m) => !m.id.startsWith("local-")).at(-1)?.id ?? null}
            canMake={props.streaming === null && props.messages.some((m) => m.role === "assistant" && m.status === "complete")}
            onMade={props.onKeyPoints}
            onThread={props.onThread}
            autoQuiz={props.autoQuiz === true}
            {...(props.onOpenBranch && props.branchesByMessage
              ? {
                  onOpenThread: (id: string) => {
                    const t = [...props.branchesByMessage!.values()].flat().find((b) => b.id === id);
                    if (t) props.onOpenBranch!(t);
                  },
                }
              : {})}
          />
        )}
      </div>

      <Composer
        label="Your question about the highlight"
        placeholder="Ask about the highlighted part"
        busy={props.busy}
        onSend={props.onSend}
        onStop={props.onStop}
        inputRef={inputRef}
      />
    </aside>
  );
}
