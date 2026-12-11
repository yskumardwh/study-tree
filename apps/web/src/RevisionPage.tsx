import { useState } from "react";
import { branchName } from "./names.ts";
import type { KeyPoints, RevisionItem, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { ago } from "./places.ts";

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

const NO_TOPIC = "No topic yet";

export function RevisionPage(props: {
  items: RevisionItem[] | null;
  onOpen: (item: RevisionItem) => void;
  onChanged: (threadId: string, change: { keyPoints?: KeyPoints; thread?: Thread }) => void;
}) {
  const [dueOnly, setDueOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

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

  return (
    <div className="revision">
      <header className="rev-head">
        <h1>Revision</h1>
        <p>
          {all.length} {all.length === 1 ? "branch" : "branches"}, {withPoints} with key points.
          {due.length > 0 ? ` ${due.length} not revised in 7+ days.` : ""}
        </p>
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
          </h2>
          <div className="rev-cards">
            {groups.get(name)!.map((i) => (
              <article key={i.thread.id} className="rev-card" aria-label={branchName(i.thread)}>
                <h3>{branchName(i.thread)}</h3>
                <p className="rev-from">
                  <span aria-hidden="true">{i.emoji ?? "📄"}</span> {i.conversationTitle}
                </p>
                {i.keyPoints ? (
                  <ul>{i.keyPoints.points.map((p, n) => <li key={n}>{p}</li>)}</ul>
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
                  <button type="button" className="open-btn" onClick={() => props.onOpen(i)}>Open branch</button>
                </footer>
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
