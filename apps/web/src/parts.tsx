import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { offerAsRequest, offerOf, replyContext } from "./replies.ts";
import { branchName } from "./names.ts";
import { gistOf } from "./fold.ts";
import type { Message, Thread } from "@study-tree/contracts";
import { AnswerText } from "./AnswerText.tsx";

const hasDiagram = (text: string) => /```mermaid\b/.test(text);

/**
 * The messages of one thread, plus the answer still streaming in.
 * Main chat (UX review item 4): your questions are the headings of your notes, numbered in the margin
 * with the same numbers as the outline tree and the map. In a branch they are plain bold lines.
 */
export function MessageList(props: {
  messages: Message[];
  streaming: string | null;
  /** Branches per main-chat message id; shown as notes under that answer. */
  branchesByMessage?: Map<string, Thread[]>;
  onOpenBranch?: (thread: Thread) => void;
  /** Main chat: answers can be highlighted, questions are numbered headings. */
  highlightable?: boolean;
  /** Fix 5: "Try again" for the last question when it got no answer. */
  onRetry?: (message: Message) => void;
  /** Item 13: "Draw it" under the latest answer when it has no diagram. */
  onDrawIt?: () => void;
  /** A (11 Dec): the latest answer ends with an offer; one click asks for it. */
  onReply?: (request: string) => void;
  /** Long chats 1a: questions folded to one line (their answers are not shown). */
  folded?: Set<string>;
  onUnfold?: (questionId: string) => void;
  /** Part 1 (11 Dec, evening): fold any question by hand. */
  onFold?: (questionId: string) => void;
}) {
  const ctxOf = (m: Message) => {
    const ctx = props.highlightable === true ? replyContext(props.messages, m.id) : null;
    return ctx ? <span className="q-ctx"> → {ctx}</span> : null;
  };
  const busy = props.streaming !== null;
  const main = props.highlightable === true;
  const lastAnswer = [...props.messages].reverse().find((m) => m.role === "assistant");
  const lastIsAnswer = props.messages.at(-1)?.role === "assistant";
  let number = 0;
  return (
    <>
      {props.messages.map((m, i) => {
        const next = props.messages[i + 1];
        const unanswered = m.role === "user" && (next === undefined ? !busy : next.role === "user");
        if (m.role === "user") number += 1;
        const branches = props.branchesByMessage?.get(m.id) ?? [];
        const prev = props.messages[i - 1];
        if (m.role === "assistant" && prev?.role === "user" && props.folded?.has(prev.id)) return null;
        if (m.role === "user" && props.folded?.has(m.id)) {
          const answer = next?.role === "assistant" ? next : undefined;
          const sideChats = answer ? (props.branchesByMessage?.get(answer.id) ?? []) : [];
          return (
            <article key={m.id} id={`msg-${m.id}`} className="msg user folded" aria-label="Your message">
              <h2 className="q">
                <button
                  type="button"
                  className="unfold"
                  aria-expanded="false"
                  title="Show this question and its answer"
                  onClick={() => props.onUnfold?.(m.id)}
                >
                  <span className="q-num"><span className="sr-only">Question </span>{number}</span>
                  <span className="q-text">{m.content}{ctxOf(m)}</span>
                  {answer && <span className="gist">{gistOf(answer.content)}</span>}
                  <span className="chev" aria-hidden="true">▸</span>
                </button>
              </h2>
              {sideChats.length > 0 && (
                <div className="fold-branches">
                  {sideChats.slice(0, 2).map((b) => (
                    <button key={b.id} type="button" className="fold-chip" onClick={() => props.onOpenBranch?.(b)}>
                      <span className="leaf-ic" aria-hidden="true" />
                      Branch: {branchName(b)}
                    </button>
                  ))}
                  {sideChats.length > 2 && (
                    <button type="button" className="fold-chip more" onClick={() => props.onUnfold?.(m.id)}>
                      +{sideChats.length - 2} more
                    </button>
                  )}
                </div>
              )}
            </article>
          );
        }
        return (
          <article
            key={m.id}
            id={`msg-${m.id}`}
            className={`msg ${m.role}${main && m.role === "user" && number === 1 ? " first" : ""}${main && m.role === "user" && props.onFold ? " can-fold" : ""}`}
            aria-label={m.role === "user" ? "Your message" : "Answer"}
          >
            {main && m.role === "user" && props.onFold && !(busy && next === undefined) && (
              <button
                type="button"
                className="fold-q"
                aria-label={`Fold question ${number}`}
                title="Fold this question and its answer to one line"
                onClick={() => props.onFold?.(m.id)}
              >
                <span aria-hidden="true">˅</span> Fold
              </button>
            )}
            <div className="who">{m.role === "user" ? "You" : "AI"}</div>
            {m.role === "user" ? (
              <>
                {main ? (
                  <h2 className="q">
                    <span className="q-num"><span className="sr-only">Question </span>{number}</span>
                    <span className="q-text">{m.content}{ctxOf(m)}</span>
                  </h2>
                ) : (
                  <p className="bq">{m.content}</p>
                )}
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
                  data-highlightable={main && !m.id.startsWith("local-") ? "" : undefined}
                  data-message-id={m.id}
                >
                  <AnswerText text={m.content} drawDiagrams />
                </div>
                {m.status === "interrupted" && <p className="note">This answer was cut off.</p>}
                {(() => {
                  const latest = !busy && lastIsAnswer && m === lastAnswer && m.status === "complete";
                  const offer = latest && props.onReply ? offerOf(m.content) : null;
                  return offer ? (
                    <button
                      type="button"
                      className="reply-offer"
                      title={`Ask: ${offerAsRequest(offer)}`}
                      onClick={() => props.onReply?.(offerAsRequest(offer))}
                    >
                      <span className="ro-yes">Yes</span>
                      <span className="ro-text">{offerAsRequest(offer).replace(/\.$/, "")}</span>
                    </button>
                  ) : null;
                })()}
                {(branches.length > 0 ||
                  (props.onDrawIt && !busy && lastIsAnswer && m === lastAnswer && m.status === "complete" && !hasDiagram(m.content))) && (
                  <div className="after">
                    {branches.map((b) => (
                      <button key={b.id} type="button" className="branch-note" onClick={() => props.onOpenBranch?.(b)}>
                        Branch: {branchName(b)}
                      </button>
                    ))}
                    {props.onDrawIt && !busy && lastIsAnswer && m === lastAnswer && m.status === "complete" && !hasDiagram(m.content) && (
                      <button type="button" className="draw-it" title="Ask for a diagram of this answer" onClick={props.onDrawIt}>
                        Draw it
                      </button>
                    )}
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
            {props.streaming ? <AnswerText text={props.streaming} drawDiagrams={false} /> : <p className="muted">Thinking…</p>}
          </div>
        </article>
      )}
    </>
  );
}

const MAX_LINES = 8;

/**
 * A message box (item 9): one line high, grows as you type up to 8 lines.
 * Enter sends, Shift+Enter makes a new line; Stop while an answer streams.
 */
export function Composer(props: {
  label: string;
  placeholder: string;
  busy: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Keyboard help under the box (main chat). */
  hint?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null> | ((el: HTMLTextAreaElement | null) => void);
}) {
  const [draft, setDraft] = useState("");
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const setBox = (el: HTMLTextAreaElement | null) => {
    boxRef.current = el;
    if (typeof props.inputRef === "function") props.inputRef(el);
    else if (props.inputRef) props.inputRef.current = el;
  };

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = "auto";
    const line = parseFloat(getComputedStyle(el).lineHeight) || 22;
    el.style.height = `${Math.min(el.scrollHeight, line * MAX_LINES + 8)}px`;
  }, [draft]);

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
          rows={1}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {props.busy ? (
          <button type="button" className="stop" onClick={props.onStop}>Stop</button>
        ) : (
          <button type="submit" className="send" disabled={!draft.trim()}>Send</button>
        )}
      </div>
      {props.hint && <p className="hint">Enter to send, Shift+Enter for a new line</p>}
    </form>
  );
}
