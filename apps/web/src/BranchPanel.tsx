import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { branchName } from "./names.ts";
import { DRAW_IT_QUESTION, MAX_BRANCH_DEPTH, type KeyPoints, type Message, type Thread } from "@study-tree/contracts";
import { levelColour } from "./nesting.ts";
import { shorten } from "./outline.ts";
import { KeyPointsCard } from "./KeyPointsCard.tsx";
import { Composer, MessageList } from "./parts.tsx";
import { Icon } from "./Icon.tsx";

/**
 * F2: a branch opens beside the main chat, which stays visible.
 * It starts with the highlighted quote; its title is the learner's first question (F3), and can be edited.
 * Item 11 (UX review): it says which question it came from, and takes you there.
 * UI pass 2: its left edge can be dragged (item 7); on a phone it fills the screen with "Back to the chat" (item 6).
 */
const WIDTH_KEY = "study-tree:branch-width";
const TRAIL_KEY = "study-tree:trail-folded";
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
  error: string | null;
  busy: boolean;
  /** Number of the main-chat question whose answer the branch came from. */
  fromNumber: number | null;
  onShowSource: () => void;
  onSend: (text: string) => void;
  onRetry: (message: Message) => void;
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
  // The quote trail can be folded to the last quote; remembered in this browser.
  const [trailFolded, setTrailFolded] = useState(() => localStorage.getItem(TRAIL_KEY) === "1");
  // A long quote shows 3 lines until you ask for all of it.
  const longQuote = (thread.anchor?.quote.length ?? 0) > 220;
  const [quoteOpen, setQuoteOpen] = useState(false);
  useEffect(() => setQuoteOpen(false), [thread.id]);
  const foldTrail = (on: boolean) => {
    setTrailFolded(on);
    localStorage.setItem(TRAIL_KEY, on ? "1" : "0");
  };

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
            <>
              <h2>{branchName(thread)}</h2>
              {props.siblings.length <= 1 && (
                <button type="button" className="add-head" onClick={props.onAskAnother} title="Start another branch on the same words">
                  + Ask another
                </button>
              )}
              <button type="button" className="icon" aria-label="Rename branch" title="Rename branch" onClick={() => setEditing(true)}>
                <Icon name="pencil" />
              </button>
            </>
          )}
          <button type="button" className="icon" aria-label="Close branch" title="Close branch (Esc)" onClick={props.onClose}>
            <Icon name="close" />
          </button>
        </div>
        {level > 1 && (
          <div className="b-path-row">
            <button type="button" className="up" onClick={() => props.onGoTo?.(above.at(-1) ?? null)} title="Back to the side chat this came from (Esc)">
              ‹ Back
            </button>
            <nav className="b-path" aria-label="Path">
              <button type="button" className="linkish" onClick={() => props.onGoTo?.(null)}>Main</button>
              {above.map((t) => (
                <span key={t.id}>
                  <span aria-hidden="true"> › </span>
                  <button type="button" className="linkish" title={branchName(t)} aria-label={branchName(t)} onClick={() => props.onGoTo?.(t)}>{shorten(branchName(t), 24)}</button>
                </span>
              ))}
              <span aria-hidden="true"> › </span>
              <span aria-current="page" title={branchName(thread)}>{shorten(branchName(thread), 32)}</span>
            </nav>
            <span className="b-level" title={`Side chat level ${level} of ${MAX_BRANCH_DEPTH}`}>Level {level}</span>
          </div>
        )}
        {/* Quote trail, pinned in the header: one line per level, so you always see how you got here. */}
        {above.length > 0 && (
          <div className={trailFolded ? "b-trail folded" : "b-trail"} aria-label="How you got here">
            {!trailFolded && above.map((t, i) => (
              <button
                key={t.id}
                type="button"
                className="tq"
                style={{ "--lc": levelColour(i + 1) } as CSSProperties}
                title={`Back to level ${i + 1}: ${branchName(t)}`}
                onClick={() => props.onGoTo?.(t)}
              >
                “{t.anchor?.quote.replace(/\s+/g, " ")}”
              </button>
            ))}
            <span className="tq now" style={{ "--lc": levelColour(level) } as CSSProperties} title={thread.anchor?.quote}>
              “{thread.anchor?.quote.replace(/\s+/g, " ")}”
            </span>
            <button type="button" className="trail-fold" onClick={() => foldTrail(!trailFolded)}>
              {trailFolded ? `Show how you got here (${above.length} more)` : "Show only the last"}
            </button>
          </div>
        )}
        {props.fromNumber !== null && (
          <p className="from">
            From{" "}
            <button type="button" className="linkish" onClick={props.onShowSource}>
              question {props.fromNumber}
            </button>
          </p>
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
        <figure className={longQuote && !quoteOpen ? "quote clamped" : "quote"}>
          <figcaption>You highlighted</figcaption>
          <div className="quote-text"><blockquote>{thread.anchor?.quote}</blockquote></div>
          {longQuote && (
            <button type="button" className="trail-fold" onClick={() => setQuoteOpen(!quoteOpen)}>
              {quoteOpen ? "Show less" : "Show all"}
            </button>
          )}
        </figure>
        {isNew && props.streaming === null && (
          <p className="empty">Ask about the highlighted part. The branch is named after your question.</p>
        )}
        {deepest && !isNew && (
          <p className="deepest">This is the deepest level ({MAX_BRANCH_DEPTH}). Side chats can't go further from here.</p>
        )}
        <MessageList
          highlightAnswers={!deepest}
          {...(props.branchesByMessage ? { branchesByMessage: props.branchesByMessage } : {})}
          {...(props.onOpenBranch ? { onOpenBranch: props.onOpenBranch } : {})}
          messages={props.messages}
          streaming={props.streaming}
          onRetry={props.onRetry}
          onDrawIt={() => props.onSend(DRAW_IT_QUESTION)}
        />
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
