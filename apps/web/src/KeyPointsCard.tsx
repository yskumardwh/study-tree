import { useState, type FormEvent } from "react";
import type { KeyPoints, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { Quiz } from "./Quiz.tsx";
import { Icon } from "./Icon.tsx";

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
  const stale = kp !== null && props.lastMessageId !== null && kp.fromMessageId !== props.lastMessageId;

  if (!kp) {
    return (
      <section className="learned empty-learned" aria-label="What I learned">
        <button type="button" className="learn-btn" disabled={!props.canMake || busy} onClick={() => void make()}>
          <span className="leaf-ic" aria-hidden="true" />
          {busy ? "Writing your key points…" : "What I learned"}
        </button>
        <p className="learn-hint">
          {props.canMake ? "Turns this branch into 3 to 5 key points and a topic, for revision." : "Ask something first; then turn the branch into key points."}
        </p>
        {error && <p role="alert" className="error">{error}</p>}
      </section>
    );
  }

  return (
    <section className="learned" aria-label="What I learned">
      <h3>What I learned</h3>
      <ul>
        {kp.points.map((p, i) => <li key={i}>{p}</li>)}
      </ul>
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
        {stale && (
          <button type="button" className="remake" disabled={!props.canMake || busy} onClick={() => void make()}>
            {busy ? "Writing…" : "Make again"}
          </button>
        )}
      </div>
      {stale && !busy && <p className="learn-hint">The branch has grown since these were made.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <Quiz key={props.thread.id} thread={props.thread} autoStart={props.autoQuiz === true} onThread={props.onThread} />
    </section>
  );
}
