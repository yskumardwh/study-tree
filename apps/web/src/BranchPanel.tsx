import { useEffect, useRef, useState, type FormEvent } from "react";
import { DRAW_IT_QUESTION, type Message, type Thread } from "@study-tree/contracts";
import { Composer, MessageList } from "./parts.tsx";

/**
 * F2: a branch opens beside the main chat, which stays visible.
 * It starts with the highlighted quote; its title is the learner's first question (F3), and can be edited.
 * Item 11 (UX review): it says which question it came from, and takes you there.
 */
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
}) {
  const { thread } = props;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(thread.title);
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const isNew = props.messages.length === 0;

  useEffect(() => {
    setTitle(thread.title);
    setEditing(false);
  }, [thread.id, thread.title]);

  // A brand-new branch is ready for the question straight away.
  useEffect(() => {
    if (isNew) inputRef.current?.focus();
  }, [thread.id, isNew]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.messages.length, props.streaming]);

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
    <aside className="branch" aria-label="Branch">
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
              <h2>{thread.title}</h2>
              <button type="button" className="icon" aria-label="Rename branch" title="Rename branch" onClick={() => setEditing(true)}>
                ✎
              </button>
            </>
          )}
          <button type="button" className="icon" aria-label="Close branch" title="Close branch (Esc)" onClick={props.onClose}>
            ✕
          </button>
        </div>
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

      <div className="msgs" aria-live="polite">
        <figure className="quote">
          <figcaption>You highlighted</figcaption>
          <blockquote>{thread.anchor?.quote}</blockquote>
        </figure>
        {isNew && props.streaming === null && (
          <p className="empty">Ask about the highlighted part. The branch is named after your question.</p>
        )}
        <MessageList
          messages={props.messages}
          streaming={props.streaming}
          onRetry={props.onRetry}
          onDrawIt={() => props.onSend(DRAW_IT_QUESTION)}
        />
        {props.error && <p role="alert" className="error">{props.error}</p>}
        <div ref={endRef} />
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
