import { useEffect, useState } from "react";
import { MAX_ANSWER_CHARS, type MyAnswerResult } from "@study-tree/contracts";
import { api, bookPageUrl } from "./api.ts";
import { Dialog } from "./persona.tsx";

/**
 * R2 Check my answer (19 Dec 2026): write an exam answer in a topic's chat; each point is checked against your books.
 * Proposal: C:\dev\proposals\2026-12-19-study-tree-r2-check-my-answer.md.
 */

export const VERDICT = {
  supported: { name: "Supported", cls: "ok", tip: "Your books say this." },
  "not in book": { name: "Not in your book", cls: "none", tip: "Your books don't say this either way. It may still be true." },
  contradicts: { name: "Contradicts your book", cls: "bad", tip: "Your book says something different." },
} as const;

/** The box to write the answer in. The question starts as the topic, and can be changed. */
export function WriteAnswer(props: { topic: string; onCheck: (question: string, answer: string) => void; onClose: () => void }) {
  // "The conduction system" reads "Explain the conduction system."; "ADH" stays as it is.
  const topic = /^[A-Z][a-z]/.test(props.topic) ? props.topic[0]!.toLowerCase() + props.topic.slice(1) : props.topic;
  const [question, setQuestion] = useState(`Explain ${topic}.`);
  const [answer, setAnswer] = useState("");
  const words = answer.trim() ? answer.trim().split(/\s+/).length : 0;
  const ready = question.trim().length > 0 && answer.trim().length >= 20;
  return (
    <Dialog label="Write an answer" onClose={props.onClose} wide>
      <form
        className="p-form ma-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          props.onCheck(question.trim(), answer.trim());
          props.onClose();
        }}
      >
        <h2>Write an answer</h2>
        <p className="t-sub">Write it as you would in the exam. Each point is checked against your books, with the page. It is not a mark.</p>
        <label>
          Question
          <input value={question} maxLength={500} onChange={(e) => setQuestion(e.target.value)} />
        </label>
        <label>
          Your answer
          <textarea value={answer} rows={12} maxLength={MAX_ANSWER_CHARS} onChange={(e) => setAnswer(e.target.value)} />
        </label>
        <p className="ma-count t-sub">{words} words{words > 800 ? ": only the first 800 are checked" : ""}. Takes about 15 seconds; about a third of a cent.</p>
        <div className="ma-actions">
          <button type="button" onClick={props.onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!ready}>Check my answer</button>
        </div>
      </form>
    </Dialog>
  );
}

/** The result, as the reply in the chat. */
export function MyAnswerCard(props: { result: MyAnswerResult; id: string }) {
  const r = props.result;
  const count = (v: keyof typeof VERDICT) => r.claims.filter((c) => c.verdict === v).length;
  return (
    <section className="ma-card" aria-labelledby={`ma-${props.id}`}>
      <h3 id={`ma-${props.id}`}>Your answer, checked against your books</h3>
      <p className="ma-q">{r.question}</p>
      {r.status === "no claims" && <p className="ma-note">No facts were found to check. Write a few sentences that state facts from your books.</p>}
      {r.status === "not covered" && <p className="ma-note">Your books don&apos;t seem to cover this answer: none of its points were found in them.</p>}
      {r.claims.length > 0 && (
        <>
          <p className="ma-tally">
            {(Object.keys(VERDICT) as (keyof typeof VERDICT)[]).map((v) => (
              <span key={v} className={`ma-chip ${VERDICT[v].cls}`}>{count(v)} {VERDICT[v].name.toLowerCase()}</span>
            ))}
          </p>
          <ol className="ma-claims">
            {r.claims.map((c) => {
              const v = VERDICT[c.verdict];
              return (
                <li key={c.n} className={`ma-claim ${v.cls}`}>
                  <details>
                    <summary>
                      <span className="ma-dot" aria-hidden="true" />
                      <span className="ma-words">{c.quote || c.claim}</span>
                      <span className="ma-verdict" title={v.tip}>{v.name}</span>
                    </summary>
                    <div className="ma-why">
                      <p>{c.reason}</p>
                      {c.bookWords && <blockquote>{c.bookWords}</blockquote>}
                      {c.page && (
                        <a className="syl-page" href={bookPageUrl(c.page.materialId, c.page.pdfPage)} target="_blank" rel="noopener">{c.page.label}</a>
                      )}
                      {c.rule && <p className="t-sub">Checked by rule: {c.rule}.</p>}
                    </div>
                  </details>
                </li>
              );
            })}
          </ol>
          {r.unchecked > 0 && <p className="t-sub">{r.unchecked} more points were not checked (25 at most).</p>}
        </>
      )}
      {r.shape.length > 0 && (
        <div className="ma-shape">
          <h4>The shape of your answer</h4>
          <ul>{r.shape.map((s, i) => <li key={i}>{s}</li>)}</ul>
        </div>
      )}
      {r.readAgain.length > 0 && (
        <div className="ma-again">
          <h4>Read again</h4>
          <ul>
            {r.readAgain.map((p) => (
              <li key={`${p.materialId}:${p.pdfPage}`}>
                <a className="syl-page" href={bookPageUrl(p.materialId, p.pdfPage)} target="_blank" rel="noopener">{p.label}</a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="ma-small t-sub">Checked against your books by Claude Haiku. This is not a mark, and a point marked &ldquo;not in your book&rdquo; may still be true.</p>
    </section>
  );
}

/** The switch in My books. Off until its evals pass. */
export function MyAnswerPanel() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.myAnswer().then((s) => setOn(s.on), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (on === null && !error) return null;
  return (
    <section className="lib-smart" aria-label="Check my answer">
      <div className="lib-smart-head">
        <h2>Check my answer</h2>
        <label className="lib-check">
          <input
            type="checkbox"
            checked={on ?? false}
            onChange={async (e) => {
              setError(null);
              try {
                setOn((await api.setMyAnswer(e.target.checked)).on);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          />
          On
        </label>
      </div>
      <p className="t-sub">
        In a topic&apos;s chat, write an exam answer and see each point checked against your books: supported, not in your book,
        or contradicting it, with the page. Your answer goes to Claude, and to Voyage when smarter search is on.
      </p>
      {error && <p className="lib-error" role="alert">{error}</p>}
    </section>
  );
}
