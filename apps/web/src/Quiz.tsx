import { useEffect, useRef, useState, type FormEvent } from "react";
import type { QuizResult, Thread } from "@study-tree/contracts";
import { api } from "./api.ts";

/**
 * B, Test me (11 Dec): three short questions from this branch's key points.
 * You answer each in a line; one check says what you got right and what to re-read.
 * Two small Claude calls (the questions, then the check). Finishing a test counts as revising the branch.
 */
type State =
  | { kind: "idle" }
  | { kind: "making" }
  | { kind: "asking"; questions: string[]; replies: string[] }
  | { kind: "checking"; questions: string[]; replies: string[] }
  | { kind: "checked"; questions: string[]; replies: string[]; results: QuizResult[] };

const VERDICT = { right: "Right", partly: "Partly", wrong: "Not yet" } as const;

export function Quiz(props: { thread: Thread; autoStart?: boolean; onThread: (t: Thread) => void }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLTextAreaElement | null>(null);
  const started = useRef(false);

  async function start() {
    setError(null);
    setState({ kind: "making" });
    try {
      const { questions } = await api.quiz(props.thread.id);
      setState({ kind: "asking", questions, replies: questions.map(() => "") });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState({ kind: "idle" });
    }
  }

  useEffect(() => {
    if (props.autoStart && !started.current) {
      started.current = true;
      void start();
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (state.kind === "asking") first.current?.focus();
  }, [state.kind]);

  async function check(e: FormEvent) {
    e.preventDefault();
    if (state.kind !== "asking") return;
    const { questions, replies } = state;
    setError(null);
    setState({ kind: "checking", questions, replies });
    try {
      const { results } = await api.checkQuiz(props.thread.id, questions.map((question, i) => ({ question, reply: replies[i] ?? "" })));
      setState({ kind: "checked", questions, replies, results });
      const { thread } = await api.markRevised(props.thread.id); // a finished test counts as revising
      props.onThread(thread);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState({ kind: "asking", questions, replies });
    }
  }

  if (state.kind === "idle" || state.kind === "making") {
    return (
      <div className="quiz-start">
        <button type="button" className="quiz-btn" disabled={state.kind === "making"} onClick={() => void start()}>
          {state.kind === "making" ? "Writing 3 questions…" : "Test me"}
        </button>
        {state.kind === "idle" && <span className="learn-hint">3 short questions on this branch.</span>}
        {error && <p role="alert" className="error">{error}</p>}
      </div>
    );
  }

  const checked = state.kind === "checked" ? state.results : null;
  const score = checked ? checked.filter((r) => r.verdict === "right").length : 0;
  return (
    <form className="quiz" aria-label="Test me" onSubmit={(e) => void check(e)}>
      <h4>
        Test me
        {checked && <span className="quiz-score">{score} of {checked.length} right</span>}
      </h4>
      <ol>
        {state.questions.map((q, i) => {
          const r = checked?.[i];
          return (
            <li key={i} className={r ? `q-${r.verdict}` : undefined}>
              <label htmlFor={`quiz-${props.thread.id}-${i}`}>{q}</label>
              {checked ? (
                <>
                  <p className="quiz-reply">{state.replies[i]?.trim() || <i>No answer</i>}</p>
                  <p className="quiz-note"><b>{VERDICT[r!.verdict]}.</b> {r!.note.replace(/^(right|partly|not yet|wrong)[.!:]?\s*/i, "")}</p>
                </>
              ) : (
                <textarea
                  id={`quiz-${props.thread.id}-${i}`}
                  ref={i === 0 ? first : undefined}
                  rows={2}
                  maxLength={2000}
                  value={state.replies[i] ?? ""}
                  disabled={state.kind === "checking"}
                  placeholder="Your answer, in a line or two"
                  onChange={(e) => {
                    if (state.kind !== "asking") return;
                    const replies = [...state.replies];
                    replies[i] = e.target.value;
                    setState({ ...state, replies });
                  }}
                />
              )}
            </li>
          );
        })}
      </ol>
      <div className="quiz-foot">
        {checked ? (
          <button type="button" className="quiz-btn" onClick={() => void start()}>New questions</button>
        ) : (
          <button type="submit" className="quiz-btn" disabled={state.kind === "checking"}>
            {state.kind === "checking" ? "Checking…" : "Check my answers"}
          </button>
        )}
        {checked && <span className="learn-hint">Counted as revised.</span>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  );
}
