import { MyAnswerCard } from "./MyAnswer.tsx";
import { Fragment, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { DEFAULT_PERSONA_ID, DRAW_IT_QUESTION, isSmallTalk, type ContextInfo, type Message, type Note, type RedoHow, type Thread } from "@study-tree/contracts";
import { offerAsRequest, offerOf, replyContext } from "./replies.ts";
import { branchName } from "./names.ts";
import { gistOf } from "./fold.ts";
import { AnswerText } from "./AnswerText.tsx";
import { bookPageUrl } from "./api.ts";
import { citeOrder, pageMap } from "./citations.ts";
import { LiveAnswer } from "./TeachingBlocks.tsx";

/** Web search: "example.com" from a page address. */
function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
import { dollarsOf, dollarsText, tokensText } from "./cost.ts";
import { AnswerNotes, BroughtNotes } from "./notes.tsx";
import { WhatClaudeSaw } from "./WhatClaudeSaw.tsx";
import { Icon } from "./Icon.tsx";
import { printAnswer } from "./print.ts";

const hasDiagram = (text: string) => /```mermaid\b/.test(text);

/** Side-space 3: words put into a one-click question, cut to about 60 characters at a space. */
export function shortQuote(q: string): string {
  const s = q.replace(/\s+/g, " ").trim();
  if (s.length <= 60) return s;
  const cut = s.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${space > 30 ? cut.slice(0, space) : cut}…`;
}

/**
 * Main page A (11 Dec): one-click questions under an answer. The latest answer is "your last answer";
 * an older one is named by its question (or, for a "yes", by how the answer starts).
 */
export function answerTools(latest: boolean, question: string | undefined, answer: string) {
  const which = latest
    ? "your last answer"
    : question && !isSmallTalk(question)
      ? `your answer to “${shortQuote(question)}”`
      : `your answer that starts “${shortQuote(gistOf(answer))}”`;
  return {
    simpler: `Explain ${which} more simply.`,
    example: `Give me a simple example for ${which}.`,
    draw: latest ? DRAW_IT_QUESTION : `Draw a small diagram of ${which}.`,
    // Teaching blocks, B3 (12 Dec): a quick check when you want one.
    check: `Give me one check question on ${which}.`,
  };
}

/** One answer's tokens, and its rough cost when the price is known. */
function answerCost(m: Message): { text: string; title: string } | null {
  if (m.inputTokens === null && m.outputTokens === null) return null;
  const usage = [{ model: m.model, inputTokens: m.inputTokens ?? 0, outputTokens: m.outputTokens ?? 0 }];
  const d = dollarsOf(usage);
  const tokens = tokensText(usage[0]!.inputTokens + usage[0]!.outputTokens);
  return {
    text: d === null ? `${tokens} tokens` : `${tokens} tokens · ${dollarsText(d)}`,
    title: `This answer: sent ${usage[0]!.inputTokens.toLocaleString()} tokens (your question and the chat so far), got ${usage[0]!.outputTokens.toLocaleString()} back.`,
  };
}

function FoldIcon() {
  return (
    <svg className="fold-ic" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Main page D: change your last question and ask it again. */
function EditQuestion(props: { initial: string; onAsk: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(props.initial);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.setSelectionRange(props.initial.length, props.initial.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = () => {
    if (text.trim()) props.onAsk(text.trim());
  };
  return (
    <form className="q-edit" onSubmit={(e) => { e.preventDefault(); ask(); }}>
      <textarea
        ref={ref}
        aria-label="Edit your question"
        value={text}
        rows={1}
        maxLength={20000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            ask();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <div className="q-edit-actions">
        <span className="q-edit-hint">The answer below is replaced.</span>
        <button type="button" className="q-edit-cancel" onClick={props.onCancel}>Cancel</button>
        <button type="submit" className="q-edit-ask" disabled={!text.trim()}>Ask again</button>
      </div>
    </form>
  );
}

/**
 * The messages of one thread, plus the answer still streaming in.
 * Main chat (UX review item 4): your questions are the headings of your notes, numbered in the margin
 * with the same numbers as the outline tree and the map. In a branch they are plain bold lines.
 */
export function MessageList(props: {
  messages: Message[];
  streaming: string | null;
  /** Long chats (13 Dec): earlier questions Claude opened while writing this answer. */
  looking?: number[];
  /** Web search (13 Dec): searches in the answer being written ("" while the words are still coming). */
  searching?: string[];
  /** Branches per main-chat message id; shown as notes under that answer. */
  branchesByMessage?: Map<string, Thread[]>;
  onOpenBranch?: (thread: Thread) => void;
  /** Main chat: answers can be highlighted, questions are numbered headings. */
  highlightable?: boolean;
  /** Nested side chats (12 Dec): a side chat's answers can be highlighted too (nothing else of the main chat's look). */
  highlightAnswers?: boolean;
  /** Fix 5: "Try again" for the last question when it got no answer. */
  onRetry?: (message: Message) => void;
  /** Item 13: "Draw it" under the latest answer when it has no diagram (a branch; the main chat has the answer tools). */
  onDrawIt?: () => void;
  /** A (11 Dec): the latest answer ends with an offer; one click asks for it. Main page A: the answer tools ask too. */
  onReply?: (request: string) => void;
  /** Small parts (12 Dec): the chat's name, for the foot of a saved PDF. */
  chatTitle?: string;
  /** Long chats 1a: questions folded to one line (their answers are not shown). */
  folded?: Set<string>;
  onUnfold?: (questionId: string) => void;
  /** Part 1 (11 Dec, evening): fold any question by hand. */
  onFold?: (questionId: string) => void;
  /** Main page A and D: ask the last question again (changed first, for an edit). 13 Dec: the old answer is kept as a version. */
  /** better (slice 4): Explain better: the same book pages, answered by the main model. */
  onRedo?: (question: Message, content?: string, how?: RedoHow, better?: boolean) => void;
  /** Answer again (13 Dec): show another version of an answer. */
  onShowVersion?: (answer: Message, n: number) => void;
  /** 13 Dec: delete one version (asked in place first). */
  onDeleteVersion?: (answer: Message, n: number) => void;
  /** Before 13 Dec, answers with a branch or a note could not be answered again; versions keep them now. Unused. */
  kept?: Set<string>;
  /** Main page C: the one-time tip on branching, under the latest answer. */
  tip?: boolean;
  onCloseTip?: () => void;
  /** Main page E: your notes, per answer. */
  notesByMessage?: Map<string, Note[]>;
  onEditNote?: (note: Note, body: string) => Promise<void>;
  onDeleteNote?: (note: Note) => Promise<void>;
  onShowNote?: (note: Note) => void;
  /** Personas (11 Dec): who gave an answer; a line marks where the chat changed persona. */
  personaOf?: (id: string | null) => { name: string; emoji: string };
  /** Bring back (12 Dec): what side chats taught, per answer they started from. */
  broughtByMessage?: Map<string, Note[]>;
  /** Open a side chat by id (undefined when it can't be opened). */
  openThread?: (threadId: string) => (() => void) | undefined;
  /** What Claude saw (12 Dec): what the panel needs to name things. */
  saw?: {
    mainMessages: Message[];
    threadName: (threadId: string) => string;
    notes: Note[];
    onGoTo?: (messageId: string) => void;
  };
}) {
  const [showGreetings, setShowGreetings] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [sawOpen, setSawOpen] = useState<string | null>(null);
  const [againOpen, setAgainOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  /** Answer again (13 Dec): the plain button, and a small menu of ways to ask again. The old answer is kept. */
  const againGroup = (m: Message, question: Message) => {
    const open = againOpen === m.id;
    const ask = (how?: RedoHow) => {
      setAgainOpen(null);
      props.onRedo?.(question, undefined, how);
    };
    return (
      <span className="again" onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setAgainOpen(null); } }}>
        <button type="button" data-tip="Ask the same question again; this answer is kept as a version" onClick={() => ask()}>
          Answer again
        </button>
        <button type="button" className="again-more" aria-label="Answer differently" aria-expanded={open}
          onClick={() => setAgainOpen(open ? null : m.id)}>
          <span aria-hidden="true">▾</span>
        </button>
        {open && (
          <span className="again-menu" role="menu" aria-label="Answer again">
            <button type="button" role="menuitem" onClick={() => ask("simpler")}>Again, more simply</button>
            <button type="button" role="menuitem" onClick={() => ask("detail")}>Again, in more detail</button>
            <button type="button" role="menuitem" onClick={() => ask("example")}>Again, with an example</button>
          </span>
        )}
      </span>
    );
  };
  /** Phase 1a slice 4: a quick answer from the books (Haiku) can be explained again by Sonnet, from the same pages. */
  const betterButton = (m: Message, question: Message) => m.contextInfo?.book?.tier === "fast" ? (
    <button
      type="button"
      className="better"
      data-tip="Claude Sonnet explains it again from the same pages (about 2 cents); this answer is kept as a version"
      onClick={() => props.onRedo?.(question, undefined, undefined, true)}
    >
      Explain better
    </button>
  ) : null;
  const sawButton = (m: Message, className?: string) => props.saw ? (
    <button
      type="button"
      {...(className ? { className } : {})}
      aria-expanded={sawOpen === m.id}
      data-tip="What went into this answer"
      onClick={() => setSawOpen((s) => (s === m.id ? null : m.id))}
    >
      What Claude saw
    </button>
  ) : null;
  const sawPanel = (m: Message) => {
    if (!props.saw || sawOpen !== m.id) return null;
    const d = m.inputTokens === null ? null : dollarsOf([{ model: m.model, inputTokens: m.inputTokens ?? 0, outputTokens: m.outputTokens ?? 0 }]);
    return (
      <WhatClaudeSaw
        answer={m}
        messages={props.messages}
        mainMessages={props.saw.mainMessages}
        threadName={props.saw.threadName}
        notes={props.saw.notes}
        costText={d === null ? null : dollarsText(d)}
        onGoTo={props.saw.onGoTo}
      />
    );
  };
  const ctxOf = (m: Message) => {
    const ctx = props.highlightable === true ? replyContext(props.messages, m.id) : null;
    return ctx ? <span className="q-ctx" title={ctx}> → {ctx}</span> : null;
  };
  const busy = props.streaming !== null;
  const main = props.highlightable === true;
  const lastAnswer = [...props.messages].reverse().find((m) => m.role === "assistant");
  const lastIsAnswer = props.messages.at(-1)?.role === "assistant";
  const lastQuestion = [...props.messages].reverse().find((m) => m.role === "user");
  // Main page fix 2: greetings before the first real question fold into one faint line (numbers stay the same).
  // Not when a branch or a note hangs on one of their answers, and not when there is no real question yet.
  const firstReal = main ? props.messages.findIndex((m) => m.role === "user" && !isSmallTalk(m.content)) : -1;
  const before = firstReal > 0 ? props.messages.slice(0, firstReal) : [];
  const greetCount = before.filter((m) => m.role === "user").length;
  const greetable = greetCount > 0 && before.every((m) => m.role === "user" ||
    ((props.branchesByMessage?.get(m.id)?.length ?? 0) === 0 && (props.notesByMessage?.get(m.id)?.length ?? 0) === 0));
  const greetHidden = greetable && !showGreetings;
  const greetLine = greetable ? (
    <button
      type="button"
      className="greet-line"
      aria-expanded={showGreetings}
      title={showGreetings ? "Fold the greetings back to one line" : "Show the greetings"}
      onClick={() => setShowGreetings((s) => !s)}
    >
      {greetCount} {greetCount === 1 ? "greeting" : "greetings"} · {showGreetings ? "hide" : "show"}
    </button>
  ) : null;
  let number = 0;
  // Personas: the question whose answer came from a different persona than the answer before it.
  const switchAt = new Map<string, string | null>();
  if (main && props.personaOf) {
    let before: string | null | undefined;
    props.messages.forEach((m, i) => {
      if (m.role !== "assistant" || m.id.startsWith("local-")) return;
      const who = m.personaId ?? DEFAULT_PERSONA_ID;
      const asked = props.messages[i - 1];
      if (before !== undefined && who !== before && asked?.role === "user") switchAt.set(asked.id, m.personaId);
      before = who;
    });
  }
  return (
    <>
      {props.messages.map((m, i) => {
        const next = props.messages[i + 1];
        const unanswered = m.role === "user" && (next === undefined ? !busy : next.role === "user");
        if (m.role === "user") number += 1;
        if (greetable && i < firstReal) {
          if (greetHidden) return i === 0 ? <div key="greet" className="greet">{greetLine}</div> : null;
        }
        const lead = greetable && i === 0 ? <div key="greet" className="greet">{greetLine}</div> : null;
        const branches = props.branchesByMessage?.get(m.id) ?? [];
        const prev = props.messages[i - 1];
        if (m.role === "assistant" && prev?.role === "user" && props.folded?.has(prev.id)) return null;
        if (m.role === "user" && props.folded?.has(m.id)) {
          const answer = next?.role === "assistant" ? next : undefined;
          const sideChats = answer ? (props.branchesByMessage?.get(answer.id) ?? []) : [];
          return (
            <Fragment key={m.id}>
              {lead}
              <article id={`msg-${m.id}`} className="msg user folded" aria-label="Your message">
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
                    <Icon name="chevron" className="chev" />
                  </button>
                </h2>
                {sideChats.length > 0 && (
                  <div className="fold-branches">
                    {sideChats.slice(0, 2).map((b) => (
                      <button key={b.id} type="button" className="fold-chip" onClick={() => props.onOpenBranch?.(b)}>
                        <span className="leaf-ic" aria-hidden="true" />
                        <span className="sr-only">Branch: </span>{branchName(b)}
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
            </Fragment>
          );
        }
        const answerAfter = m.role === "user" && next?.role === "assistant" ? next : undefined;
        const canEdit = main && m.role === "user" && props.onRedo !== undefined && !busy && m === lastQuestion &&
          !m.id.startsWith("local-");
        const canFold = main && m.role === "user" && props.onFold !== undefined && !(busy && next === undefined);
        const latest = m.role === "assistant" && !busy && lastIsAnswer && m === lastAnswer;
        const notes = props.notesByMessage?.get(m.id) ?? [];
        const cost = m.role === "assistant" ? answerCost(m) : null;
        const tools = main && m.role === "assistant" && !busy && !m.id.startsWith("local-") &&
          (m.status === "complete" || (latest && m.status === "interrupted"))
          ? answerTools(latest, prev?.role === "user" ? prev.content : undefined, m.content)
          : null;
        // R2: a Check my answer card is checked again by writing the answer again, not by Answer again.
        const canRedo = latest && props.onRedo !== undefined && prev?.role === "user" && !m.id.startsWith("local-") && !m.contextInfo?.myAnswer;
        const switched = switchAt.has(m.id) && props.personaOf ? props.personaOf(switchAt.get(m.id) ?? null) : null;
        return (
          <Fragment key={m.id}>
            {lead}
            {switched && (
              <p className="persona-switch" role="note">
                <span>From here: answering as <span aria-hidden="true">{switched.emoji}</span> {switched.name}</span>
              </p>
            )}
            <article
              id={`msg-${m.id}`}
              className={`msg ${m.role}${main && m.role === "user" && number === 1 ? " first" : ""}${canFold ? " can-fold" : ""}${canEdit ? " can-edit" : ""}${latest ? " latest" : ""}`}
              aria-label={m.role === "user" ? "Your message" : "Answer"}
            >
              {(canFold || canEdit) && editing !== m.id && (
                <div className="q-tools">
                  {canEdit && (
                    <button
                      type="button"
                      className="edit-q"
                      aria-label="Edit your last question"
                      title="Change your question and ask it again"
                      onClick={() => setEditing(m.id)}
                    >
                      <Icon name="pencil" /> Edit
                    </button>
                  )}
                  {canFold && (
                    <button
                      type="button"
                      className="fold-q"
                      aria-label={`Fold question ${number}`}
                      title="Fold this question and its answer to one line"
                      onClick={() => props.onFold?.(m.id)}
                    >
                      <FoldIcon /> Fold
                    </button>
                  )}
                </div>
              )}
              <div className="who">{m.role === "user" ? "You" : "AI"}</div>
              {m.role === "user" ? (
                <>
                  {main && editing === m.id && canEdit ? (
                    <div className="q editing">
                      <span className="q-num"><span className="sr-only">Question </span>{number}</span>
                      <EditQuestion
                        initial={m.content}
                        onCancel={() => setEditing(null)}
                        onAsk={(text) => {
                          setEditing(null);
                          props.onRedo?.(m, text);
                        }}
                      />
                    </div>
                  ) : main ? (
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
                    data-highlightable={(main || props.highlightAnswers === true) && !m.id.startsWith("local-") ? "" : undefined}
                    data-message-id={m.id}
                  >
                    <AnswerText text={m.content} drawDiagrams marks={m.contextInfo?.answerCheck?.marks} pages={m.contextInfo?.book?.pages} />
                  </div>
                  {(m.contextInfo?.search?.sources.length ?? 0) > 0 && (
                    <div className="sources">
                      <p className="sources-title" id={`src-${m.id}`}>Sources from the web</p>
                      <ol aria-labelledby={`src-${m.id}`}>
                        {m.contextInfo!.search!.sources.map((s) => (
                          <li key={s.url}>
                            <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a>{" "}
                            <span className="sources-site">{siteOf(s.url)}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {m.contextInfo?.book && <BookPages book={m.contextInfo.book} id={m.id} text={m.content} />}
                  {m.contextInfo?.myAnswer && <MyAnswerCard result={m.contextInfo.myAnswer} id={m.id} />}
                  {m.status === "interrupted" && <p className="note">This answer was cut off.</p>}
                  {m.role === "assistant" && m.version && props.onShowVersion && (() => {
                    // 13 Dec: numbers don't shift when a version is deleted, so step through the ones that exist.
                    const v = m.version;
                    const prev = v.ns.filter((x) => x < v.n).at(-1);
                    const next = v.ns.find((x) => x > v.n);
                    const gapless = v.ns.every((x, i) => x === i + 1);
                    return (
                      <div className="versions" role="group" aria-label="Answer versions">
                        <button type="button" aria-label="Previous version" disabled={busy || prev === undefined}
                          onClick={() => prev !== undefined && props.onShowVersion?.(m, prev)}>‹</button>
                        <span>{gapless ? `Version ${v.n} of ${v.of}` : `Version ${v.n} · ${v.of} versions`}</span>
                        <button type="button" aria-label="Next version" disabled={busy || next === undefined}
                          onClick={() => next !== undefined && props.onShowVersion?.(m, next)}>›</button>
                        {props.onDeleteVersion && (deleting === m.id ? (
                          <span className="v-ask" role="group" aria-label="Delete this version?">
                            <span>Delete version {v.n}? This can't be undone.</span>
                            <button type="button" className="v-del" disabled={busy} onClick={() => {
                              setDeleting(null);
                              props.onDeleteVersion?.(m, v.n);
                            }}>Delete</button>
                            <button type="button" onClick={() => setDeleting(null)}>Cancel</button>
                          </span>
                        ) : (
                          <button type="button" className="v-delete" disabled={busy} data-tip="Delete the version shown here"
                            onClick={() => setDeleting(m.id)}>Delete this version</button>
                        ))}
                      </div>
                    );
                  })()}
                  {(() => {
                    const offer = latest && m.status === "complete" && props.onReply ? offerOf(m.content) : null;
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
                  {notes.length > 0 && props.onEditNote && props.onDeleteNote && (
                    <AnswerNotes notes={notes} onEdit={props.onEditNote} onDelete={props.onDeleteNote} onShow={props.onShowNote} />
                  )}
                  {(props.broughtByMessage?.get(m.id)?.length ?? 0) > 0 && props.onEditNote && props.onDeleteNote && (
                    <BroughtNotes
                      notes={props.broughtByMessage!.get(m.id)!}
                      onOpen={(id) => props.openThread?.(id)}
                      onEdit={props.onEditNote}
                      onDelete={props.onDeleteNote}
                      onShow={props.onShowNote}
                    />
                  )}
                  {(branches.length > 0 || (!main && props.onDrawIt && latest && m.status === "complete" && !hasDiagram(m.content))) && (
                    <div className="after">
                      {branches.map((b) => (
                        <button key={b.id} type="button" className="branch-note" onClick={() => props.onOpenBranch?.(b)}>
                          <span className="leaf-ic" aria-hidden="true" />
                          <span className="sr-only">Branch: </span><span className="bn-name">{branchName(b)}</span>
                          {props.broughtByMessage?.get(m.id)?.some((n) => n.branchThreadId === b.id) && (
                            <span className="bn-done" title="Brought back">✓<span className="sr-only"> brought back</span></span>
                          )}
                        </button>
                      ))}
                      {!main && props.onDrawIt && latest && m.status === "complete" && !hasDiagram(m.content) && (
                        <button type="button" className="draw-it" title="Ask for a diagram of this answer" onClick={props.onDrawIt}>
                          Draw it
                        </button>
                      )}
                    </div>
                  )}
                  {tools && (
                    <div className={latest ? "a-tools" : "a-tools older"} role="group" aria-label="Answer tools">
                      <button
                        type="button"
                        data-tip="Copy this answer as Markdown text"
                        onClick={() => {
                          void navigator.clipboard?.writeText(m.content).then(() => {
                            setCopied(m.id);
                            window.setTimeout(() => setCopied((c) => (c === m.id ? null : c)), 1500);
                          }).catch(() => undefined);
                        }}
                      >
                        {copied === m.id ? "Copied" : "Copy answer"}
                      </button>
                      <button
                        type="button"
                        data-tip="Print or save only this answer as a PDF"
                        onClick={(e) => {
                          const box = e.currentTarget.closest(".answer")?.querySelector<HTMLElement>("[data-message-id]");
                          if (box) printAnswer(box, prev?.role === "user" ? prev.content : undefined, props.chatTitle);
                        }}
                      >
                        Save as PDF
                      </button>
                      {sawButton(m)}
                      {m.status === "complete" && props.onReply && !m.contextInfo?.myAnswer && (
                        <>
                          <button type="button" className="ask" data-tip={`Ask: ${tools.simpler}`} onClick={() => props.onReply?.(tools.simpler)}>
                            Explain more simply
                          </button>
                          <button type="button" className="ask" data-tip={`Ask: ${tools.example}`} onClick={() => props.onReply?.(tools.example)}>
                            Give an example
                          </button>
                          {!hasDiagram(m.content) && (
                            <button type="button" className="ask draw-it" data-tip={`Ask: ${tools.draw}`} onClick={() => props.onReply?.(tools.draw)}>
                              Draw it
                            </button>
                          )}
                          <button type="button" className="ask" data-tip={`Ask: ${tools.check}`} onClick={() => props.onReply?.(tools.check)}>
                            Check me
                          </button>
                        </>
                      )}
                      {canRedo && prev?.role === "user" && betterButton(m, prev)}
                      {canRedo && prev?.role === "user" && againGroup(m, prev)}
                      {cost && <span className="a-cost" data-tip={cost.title} data-tip-end=""><Icon name="coins" />{cost.text}</span>}
                    </div>
                  )}
                  {!main && m.role === "assistant" && m.status !== "failed" && !m.id.startsWith("local-") && (props.saw || (canRedo && prev?.role === "user")) && (
                    <div className="saw-row">
                      {props.saw && sawButton(m, "saw-link")}
                      {canRedo && prev?.role === "user" && betterButton(m, prev)}
                      {canRedo && prev?.role === "user" && againGroup(m, prev)}
                    </div>
                  )}
                  {sawPanel(m)}
                  {latest && props.tip && (
                    <div className="tip" role="note">
                      <Icon name="bulb" className="tip-ic" />
                      <span><b>Tip:</b> select any words in an answer to ask about just that part. It opens a branch beside the chat.</span>
                      <button type="button" className="tip-x" aria-label="Close tip" title="Don't show this again" onClick={props.onCloseTip}><Icon name="close" /></button>
                    </div>
                  )}
                </div>
              )}
            </article>
          </Fragment>
        );
      })}
      {props.streaming !== null && (
        <article className="msg assistant" aria-label="Answer" aria-busy="true">
          <div className="who">AI</div>
          <div className="answer">
            {(props.searching?.length ?? 0) > 0 && (
              <p className="looking-back searching" role="status">
                {props.searching!.map((q, i) => (
                  <span key={i}>
                    {q === "" ? "Searching the web…" : i === props.searching!.length - 1 && !props.streaming ? `Searching the web for “${q}”…` : `Searched the web for “${q}”.`}{" "}
                  </span>
                ))}
              </p>
            )}
            {(props.looking?.length ?? 0) > 0 && (
              <p className="looking-back" role="status">
                {props.looking!.map((n, i) => (
                  <span key={i}>{i === props.looking!.length - 1 && !props.streaming ? `Looking back at question ${n}…` : `Looked back at question ${n}.`} </span>
                ))}
              </p>
            )}
            {props.streaming ? (
              <LiveAnswer.Provider value={true}>
                <AnswerText text={props.streaming} drawDiagrams={false} streaming />
              </LiveAnswer.Provider>
            ) : <p className="muted">Thinking…</p>}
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

/**
 * Phase 1a slice 4 (16 Dec): the book pages an answer was given, each opening the book at that page.
 * Numbered sources (20 Dec): the pages the answer cites come first, numbered as the small numbers in its text; a label
 * not among the pages given keeps its number without a link. The other pages it was given follow, unnumbered.
 */
function BookPages(props: { book: NonNullable<ContextInfo["book"]>; id: string; text: string }) {
  const { book } = props;
  const order = citeOrder(props.text);
  const pages = pageMap(book.pages);
  const others = book.pages.filter((p) => !order.has(p.label));
  const model = book.tier === "fast" ? "Claude Haiku" : "Claude Sonnet";
  const why = { topic: "the pages linked to this topic", better: "the same pages, explained again", exam: "exam practice from these pages", search: "the best pages for this question" }[book.how];
  return (
    <div className="book-pages">
      <p className="sources-title" id={`book-${props.id}`}>
        From your books <span className="book-why">{why}, answered by {model}</span>
      </p>
      {book.search === "smart" && (
        <p className="book-search">{book.weak ? "Found by smarter search, but only weak matches: your books may not cover this." : "Found by smarter search (words and meaning)."}</p>
      )}
      {book.search === "words" && book.fallback && (
        <p className="book-search">Found by word search: smarter search was not used ({book.fallback}).</p>
      )}
      {book.pages.length === 0 ? (
        <p className="book-none">No page in your books matched, so this answer is not from your material.</p>
      ) : order.size === 0 ? (
        <ul aria-labelledby={`book-${props.id}`}>
          {book.pages.map((p) => (
            <li key={`${p.materialId}:${p.pdfPage}`}>
              <a className="syl-page" href={bookPageUrl(p.materialId, p.pdfPage)} target="_blank" rel="noopener">{p.label}</a>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <ol className="book-cited" aria-label="Sources">
            {[...order.keys()].map((label) => {
              const p = pages.get(label);
              return (
                <li key={label}>
                  {p
                    ? <a className="syl-page" href={bookPageUrl(p.materialId, p.pdfPage)} target="_blank" rel="noopener">{label}</a>
                    : <span className="cite-unknown">{label} <span className="t-sub">(not among the pages given)</span></span>}
                </li>
              );
            })}
          </ol>
          {others.length > 0 && (
            <div className="book-also">
              <span id={`also-${props.id}`}>Also given to Claude:</span>
              <ul aria-labelledby={`also-${props.id}`}>
                {others.map((p) => (
                  <li key={`${p.materialId}:${p.pdfPage}`}>
                    <a className="syl-page" href={bookPageUrl(p.materialId, p.pdfPage)} target="_blank" rel="noopener">{p.label}</a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
