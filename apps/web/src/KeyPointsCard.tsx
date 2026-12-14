import { useState, type FormEvent } from "react";
import type { KeyPoints, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { Quiz } from "./Quiz.tsx";
import { Icon } from "./Icon.tsx";
import { NoteView } from "./NoteView.tsx";
import { SaveMenu } from "./SaveMenu.tsx";
import { noteDoc } from "./saveDoc.ts";

/**
 * Step 5 (F5): "What I learned". One click makes 3–5 key points and a topic tag from this branch,
 * saved with it. The topic can be changed; a topic you set is kept when the points are made again.
 * If the branch has grown since, "Make again" remakes them from the whole branch.
 */
export function KeyPointsCard(props: {
  thread: Thread;
  keyPoints: KeyPoints | null;
  /** The branch's last saved message: newer than the points means they can be made again. */
  lastMessageId: string | null;
  /** There is a finished answer to learn from, and nothing is streaming. */
  canMake: boolean;
  onMade: (keyPoints: KeyPoints, thread: Thread) => void;
  onThread: (thread: Thread) => void;
  /** B: opened from Revision's "Test me": the test starts at once. */
  autoQuiz?: boolean;
  /** Notes (13 Dec): open a deeper side chat named under Refs. */
  onOpenThread?: (threadId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [topic, setTopic] = useState<string | null>(null); // non-null while editing

  async function make() {
    setBusy(true);
    setError(null);
    try {
      const { keyPoints, thread } = await api.makeKeyPoints(props.thread.id);
      props.onMade(keyPoints, thread);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveTopic(e: FormEvent) {
    e.preventDefault();
    if (topic === null) return;
    try {
      const { thread } = await api.setTopic(props.thread.id, topic.trim());
      props.onThread(thread);
      setTopic(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const kp = props.keyPoints;
  const grown = kp !== null && props.lastMessageId !== null && kp.fromMessageId !== props.lastMessageId;
  // Notes (13 Dec): key points made before notes can be made again in the new layout, when you choose.
  const oldLayout = kp !== null && kp.gist === null;
  const stale = grown || oldLayout;

  if (!kp) {
    return (
      <section className="learned empty-learned" aria-label="What I learned">
        <button type="button" className="learn-btn" disabled={!props.canMake || busy} onClick={() => void make()}>
          <span className="leaf-ic" aria-hidden="true" />
          {busy ? "Writing your key points…" : "What I learned"}
        </button>
        <span className="learn-hint">
          {props.canMake ? "turn this branch into key points for revision" : "ask something first, then turn it into key points"}
        </span>
        {error && <p role="alert" className="error">{error}</p>}
      </section>
    );
  }

  return (
    <section className="learned" aria-label="What I learned">
      <h3>What I learned</h3>
      <NoteView note={kp} quote={props.thread.anchor?.quote ?? null} {...(props.onOpenThread ? { onOpen: props.onOpenThread } : {})} />
      <div className="learn-foot">
        {topic !== null ? (
          <form className="topic-edit" onSubmit={(e) => void saveTopic(e)}>
            <input
              aria-label="Topic"
              value={topic}
              maxLength={40}
              autoFocus
              placeholder="e.g. RAG"
              onChange={(e) => setTopic(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault(); // cancels the edit, does not close the branch
                  setTopic(null);
                }
              }}
            />
            <button type="submit">Save</button>
          </form>
        ) : (
          <button type="button" className="topic-chip" title="Change the topic" onClick={() => setTopic(props.thread.topic ?? "")}>
            {props.thread.topic ? <>Topic: <b>{props.thread.topic}</b></> : "Add a topic"} <Icon name="pencil" />
          </button>
        )}
        <SaveMenu className="save-note" label="Save note" build={() => noteDoc(props.thread, kp, null)} />
        {stale && (
          <button type="button" className="remake" disabled={!props.canMake || busy} onClick={() => void make()}>
            {busy ? "Writing…" : "Make again"}
          </button>
        )}
      </div>
      {grown && !busy && <p className="learn-hint">The branch has grown since these were made.</p>}
      {!grown && oldLayout && !busy && <p className="learn-hint">Made before notes had headings. Make again for Gist, Exact and Still open.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <Quiz key={props.thread.id} thread={props.thread} autoStart={props.autoQuiz === true} onThread={props.onThread} />
    </section>
  );
}
