import { useState } from "react";
import { branchName } from "./names.ts";
import type { KeyPoints, NoteItem, RevisionItem, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { ago } from "./places.ts";
import { Icon } from "./Icon.tsx";
import { NoteView } from "./NoteView.tsx";

/**
 * Step 5 (F6): the revision page. Every branch from every chat, grouped by topic, each with its key points.
 * Open one to carry on (that counts as revising it). Filter: not revised in 7+ days.
 */
const WEEK = 7 * 86400000;

/** When a branch was last gone over: revised, else when its key points were made, else when it was made. */
export const lastSeen = (i: RevisionItem) =>
  Date.parse(i.thread.lastRevisedAt ?? i.keyPoints?.createdAt ?? i.thread.createdAt);
/** A branch with key points that you have not gone over for a week. */
export const isDue = (i: RevisionItem, now = Date.now()) => i.keyPoints !== null && now - lastSeen(i) >= WEEK;

const NO_TOPIC = "Without a topic";

export function RevisionPage(props: {
  items: RevisionItem[] | null;
  /** Main page E: your notes, newest first. */
  notes: NoteItem[];
  onOpenNote: (note: NoteItem) => void;
  onOpen: (item: RevisionItem, quiz?: boolean) => void;
  /** E: a topic as study cards. */
  onCards: (topic: string, items: RevisionItem[]) => void;
  onChanged: (threadId: string, change: { keyPoints?: KeyPoints; thread?: Thread }) => void;
}) {
  const [dueOnly, setDueOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  // C (11 Dec): key points for every branch that has answers but none yet. Asks first: one Claude call each.
  const [all_, setAll] = useState<{ kind: "ask" } | { kind: "making"; done: number; total: number; failed: number } | { kind: "done"; made: number; failed: number } | null>(null);

  async function makeAll(todo: RevisionItem[]) {
    let failed = 0;
    for (const [n, i] of todo.entries()) {
      setAll({ kind: "making", done: n, total: todo.length, failed });
      try {
        const { keyPoints, thread } = await api.makeKeyPoints(i.thread.id);
        props.onChanged(i.thread.id, { keyPoints, thread });
      } catch {
        failed += 1;
      }
    }
    setAll({ kind: "done", made: todo.length - failed, failed });
  }

  async function make(i: RevisionItem) {
    setBusy(i.thread.id);
    setError(null);
    try {
      const { keyPoints, thread } = await api.makeKeyPoints(i.thread.id);
      props.onChanged(i.thread.id, { keyPoints, thread });
    } catch (err) {
      setError({ id: i.thread.id, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  }

  async function revised(i: RevisionItem) {
    const { thread } = await api.markRevised(i.thread.id);
    props.onChanged(i.thread.id, { thread });
  }

  if (props.items === null) return <div className="revision"><p className="muted">Loading your branches…</p></div>;
  const all = props.items;
  const due = all.filter((i) => isDue(i));
  const shown = dueOnly ? due : all;
  const groups = new Map<string, RevisionItem[]>();
  for (const i of shown) {
    const t = i.thread.topic ?? NO_TOPIC;
    groups.set(t, [...(groups.get(t) ?? []), i]);
  }
  const names = [...groups.keys()].sort((a, b) => (a === NO_TOPIC ? 1 : b === NO_TOPIC ? -1 : a.localeCompare(b)));
  const withPoints = all.filter((i) => i.keyPoints).length;
  const todo = all.filter((i) => !i.keyPoints && i.answers > 0);

  return (
    <div className="revision">
      <header className="rev-head">
        <h1>Revision</h1>
        <p>
          {all.length} {all.length === 1 ? "branch" : "branches"}, {withPoints} with key points.
          {due.length > 0 ? ` ${due.length} not revised in 7+ days.` : ""}
        </p>
        {(todo.length > 0 || all_ !== null) && (
          <div className="make-all" role="status">
            {all_ === null && todo.length > 0 && (
              <button type="button" className="learn-btn small" onClick={() => setAll({ kind: "ask" })}>
                <span className="leaf-ic" aria-hidden="true" />
                Make key points for all {todo.length}
              </button>
            )}
            {all_?.kind === "ask" && (
              <>
                <span>This makes {todo.length} Claude {todo.length === 1 ? "call" : "calls"}, one per branch. Go ahead?</span>
                <button type="button" className="learn-btn small" onClick={() => void makeAll(todo)}>Make them</button>
                <button type="button" className="ghost-btn" onClick={() => setAll(null)}>Cancel</button>
              </>
            )}
            {all_?.kind === "making" && <span>Writing key points: {all_.done + 1} of {all_.total}…</span>}
            {all_?.kind === "done" && (
              <>
                <span>
                  Made key points for {all_.made} {all_.made === 1 ? "branch" : "branches"}.
                  {all_.failed > 0 ? ` ${all_.failed} could not be made; try those again on their cards.` : ""}
                </span>
                <button type="button" className="ghost-btn" onClick={() => setAll(null)}>OK</button>
              </>
            )}
          </div>
        )}
        <div className="view-toggle" role="group" aria-label="Show">
          <button type="button" aria-pressed={!dueOnly} onClick={() => setDueOnly(false)}>All</button>
          <button type="button" aria-pressed={dueOnly} onClick={() => setDueOnly(true)}>Not revised in 7+ days</button>
        </div>
      </header>

      {all.length === 0 && (
        <p className="rev-empty">No branches yet. Select part of an answer and ask about it: each branch shows up here, with what you learned.</p>
      )}
      {all.length > 0 && shown.length === 0 && (
        <p className="rev-empty">Nothing to revise: you have gone over every branch in the last 7 days.</p>
      )}

      {names.map((name) => (
        <section key={name} className="rev-group" aria-label={name}>
          <h2>
            {name} <small>{groups.get(name)!.length}</small>
            {groups.get(name)!.some((i) => i.answers > 0) && (
              <button type="button" className="ghost-btn rev-cards-btn" onClick={() => props.onCards(name, groups.get(name)!)}>
                Study cards
              </button>
            )}
          </h2>
          <div className="rev-cards">
            {groups.get(name)!.map((i) => (
              <article
                key={i.thread.id}
                className="rev-card"
                aria-label={branchName(i.thread)}
                // Refine 11: the whole tile opens the branch (keyboard: the Open branch button).
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("button, a, input, textarea")) return;
                  if (window.getSelection()?.toString()) return;
                  props.onOpen(i);
                }}
              >
                <h3>{branchName(i.thread)}</h3>
                <p className="rev-from">
                  <span aria-hidden="true">{i.emoji ?? "📄"}</span> {i.conversationTitle}
                </p>
                {/* Nested side chats (12 Dec): where this side chat sits. */}
                {(i.path?.length ?? 0) > 0 && <p className="rev-path">Inside {i.path!.join(" › ")}</p>}
                {i.keyPoints ? (
                  <NoteView note={i.keyPoints} quote={i.thread.anchor?.quote ?? null} compact />
                ) : i.answers > 0 ? (
                  <button type="button" className="learn-btn small" disabled={busy === i.thread.id} onClick={() => void make(i)}>
                    <span className="leaf-ic" aria-hidden="true" />
                    {busy === i.thread.id ? "Writing your key points…" : "Make key points"}
                  </button>
                ) : (
                  <p className="muted">No answers in this branch yet.</p>
                )}
                {error?.id === i.thread.id && <p role="alert" className="error">{error.text}</p>}
                <footer>
                  <span className={isDue(i) ? "rev-when due" : "rev-when"}>
                    {i.thread.lastRevisedAt ? `Revised ${ago(Date.parse(i.thread.lastRevisedAt))}` : "Not revised yet"}
                  </span>
                  {i.keyPoints && (
                    <button type="button" className="ghost-btn" onClick={() => void revised(i)}>Mark revised</button>
                  )}
                  {i.keyPoints && (
                    <button type="button" className="ghost-btn" onClick={() => props.onOpen(i, true)}>Test me</button>
                  )}
                  <button type="button" className="open-btn" onClick={() => props.onOpen(i)}>Open branch <Icon name="chevron" /></button>
                </footer>
              </article>
            ))}
          </div>
        </section>
      ))}

      {!dueOnly && props.notes.length > 0 && (
        <section className="rev-group rev-notes" aria-label="Your notes">
          <h2>Your notes <small>{props.notes.length}</small></h2>
          <div className="rev-cards">
            {props.notes.map((n) => (
              <article key={n.id} className="rev-card rev-note" aria-label={`Note: ${n.body.slice(0, 40)}`}>
                <p className="rev-note-quote">on “{n.quote.length > 90 ? `${n.quote.slice(0, 88).trimEnd()}…` : n.quote}”</p>
                <p className="rev-note-body">{n.body}</p>
                <p className="rev-from">
                  <span aria-hidden="true">{n.emoji ?? "📄"}</span> {n.conversationTitle}
                  {n.question ? <> · {n.question.length > 60 ? `${n.question.slice(0, 58).trimEnd()}…` : n.question}</> : null}
                </p>
                <footer>
                  <span className="rev-when">Written {ago(Date.parse(n.createdAt))}</span>
                  <button type="button" className="open-btn" onClick={() => props.onOpenNote(n)}>Open in chat</button>
                </footer>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
