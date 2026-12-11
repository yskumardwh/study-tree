import { useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import Markdown from "react-markdown";
import type { Message, Thread } from "@study-tree/contracts";

/** The messages of one thread, plus the answer still streaming in. */
export function MessageList(props: {
  messages: Message[];
  streaming: string | null;
  /** Branches per main-chat message id; shown as links under that answer. */
  branchesByMessage?: Map<string, Thread[]>;
  onOpenBranch?: (thread: Thread) => void;
  /** Answers can be highlighted to ask about them (main chat only in v0). */
  highlightable?: boolean;
  /** Fix 5: "Try again" for the last question when it got no answer. */
  onRetry?: (message: Message) => void;
}) {
  const busy = props.streaming !== null;
  return (
    <>
      {props.messages.map((m, i) => {
        const next = props.messages[i + 1];
        const unanswered = m.role === "user" && (next === undefined ? !busy : next.role === "user");
        return (
          <article
            key={m.id}
            id={`msg-${m.id}`}
            className={`msg ${m.role}`}
            aria-label={m.role === "user" ? "Your message" : "Answer"}
          >
            <div className="who">{m.role === "user" ? "You" : "AI"}</div>
            {m.role === "user" ? (
              <>
                <div className="bubble">{m.content}</div>
                {unanswered && (
                  <p className="no-answer">
                    No answer.
                    {next === undefined && props.onRetry && (
                      <button type="button" onClick={() => props.onRetry?.(m)}>Try again</button>
                    )}
                  </p>
                )}
              </>
            ) : (
              <div className="answer">
                <div
                  data-highlightable={props.highlightable && !m.id.startsWith("local-") ? "" : undefined}
                  data-message-id={m.id}
                >
                  <Markdown>{m.content}</Markdown>
                </div>
                {m.status === "interrupted" && <p className="note">This answer was cut off.</p>}
                {(props.branchesByMessage?.get(m.id) ?? []).length > 0 && (
                  <div className="chips">
                    {props.branchesByMessage!.get(m.id)!.map((b) => (
                      <button key={b.id} type="button" className="branch-link" onClick={() => props.onOpenBranch?.(b)}>
                        ↳ {b.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </article>
        );
      })}
      {props.streaming !== null && (
        <article className="msg assistant" aria-label="Answer" aria-busy="true">
          <div className="who">AI</div>
          <div className="answer">
            {props.streaming ? <Markdown>{props.streaming}</Markdown> : <p className="muted">Thinking…</p>}
          </div>
        </article>
      )}
    </>
  );
}

/** A message box: Enter sends, Shift+Enter makes a new line; Stop while an answer streams. */
export function Composer(props: {
  label: string;
  placeholder: string;
  busy: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  inputRef?: RefObject<HTMLTextAreaElement | null> | ((el: HTMLTextAreaElement | null) => void);
}) {
  const [draft, setDraft] = useState("");
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const setBox = (el: HTMLTextAreaElement | null) => {
    boxRef.current = el;
    if (typeof props.inputRef === "function") props.inputRef(el);
    else if (props.inputRef) props.inputRef.current = el;
  };
  function submit(e?: FormEvent) {
    e?.preventDefault();
    // Read the box itself: React's saved draft can lag one keystroke behind when Enter comes right after typing.
    const text = (boxRef.current?.value ?? draft).trim();
    if (!text || props.busy) return;
    setDraft("");
    props.onSend(text);
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }
  return (
    <form className="input" onSubmit={submit}>
      <div className="box">
        <textarea
          ref={setBox}
          aria-label={props.label}
          placeholder={props.placeholder}
          value={draft}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {props.busy ? (
          <button type="button" onClick={props.onStop}>Stop</button>
        ) : (
          <button type="submit" disabled={!draft.trim()}>Send</button>
        )}
      </div>
    </form>
  );
}
