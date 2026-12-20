import { useCallback, useEffect, useState } from "react";
import type { SmartSearchResponse, Subject } from "@study-tree/contracts";
import { api } from "./api.ts";

/**
 * Part B (19 Dec 2026): smarter search. Off at first. When on, questions find their pages by words and by meaning,
 * and a reranker picks the best ones. Each subject's books are prepared once: their pages go to Voyage (MongoDB),
 * which turns each into a vector. The estimate is shown first; preparing is the only paid step, and fits inside
 * Voyage's free tokens for a long time.
 */

/** voyage-4's list price after the free 200 million tokens (MongoDB docs, checked 18 Dec 2026). */
const PRICE_PER_M = 0.06;
const costText = (tokens: number) => {
  const dollars = (tokens / 1e6) * PRICE_PER_M;
  return dollars < 0.01 ? "under $0.01" : `about $${dollars.toFixed(2)}`;
};

export function SmartSearchPanel(props: { subjects: Subject[] }) {
  const [state, setState] = useState<SmartSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await api.smartSearch());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  // The books can change on this page (added, read, removed), so the counts are read again when they do.
  const booksKey = props.subjects.map((s) => `${s.id}:${s.materials.map((m) => `${m.id}${m.status}`).join(",")}`).join("|");
  useEffect(() => void refresh(), [refresh, booksKey]);

  if (!state) return null;
  if (!state.available) {
    return (
      <section className="lib-smart" aria-label="Smarter search">
        <h2>Smarter search</h2>
        <p className="t-sub">Needs a Voyage key: add VOYAGE_API_KEY to the .env file and start the app again. Until then, questions find pages by their words.</p>
      </section>
    );
  }

  const toggle = async (on: boolean) => {
    setError(null);
    try {
      setState(await api.setSmartSearch(on));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const prepare = async (subjectId: string) => {
    setError(null);
    setBusy(subjectId);
    try {
      await api.prepareSearch(subjectId);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await refresh();
    } finally {
      setBusy(null);
    }
  };
  const nameOf = (id: string) => props.subjects.find((s) => s.id === id)?.name ?? "A subject";
  const withBooks = state.subjects.filter((s) => s.pages > 0);

  return (
    <section className="lib-smart" aria-label="Smarter search">
      <div className="lib-smart-head">
        <h2>Smarter search</h2>
        <label className="lib-check">
          <input type="checkbox" checked={state.on} onChange={(e) => void toggle(e.target.checked)} />
          On
        </label>
      </div>
      <p className="t-sub">
        Finds pages by meaning as well as by words, so everyday words and Telugu questions find the right page more often.
        Each book is prepared once: its pages go to Voyage (MongoDB, in the US) to be turned into numbers.
        {state.on ? " New books are prepared as soon as they are read." : ""}
      </p>
      {withBooks.length > 0 && (
        <ul className="lib-smart-list">
          {withBooks.map((s) => (
            <li key={s.subjectId}>
              <span>
                <strong>{nameOf(s.subjectId)}</strong>: {s.embedded} of {s.pages} pages prepared
              </span>
              {s.todo > 0 &&
                (busy === s.subjectId ? (
                  <span className="t-sub" role="status">Preparing {s.todo} pages…</span>
                ) : (
                  <button type="button" onClick={() => void prepare(s.subjectId)} disabled={busy !== null}>
                    Prepare {s.todo} pages ({costText(s.tokens)}; free inside Voyage&apos;s free tokens)
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {state.on && withBooks.some((s) => s.todo > 0) && (
        <p className="t-sub">Until a subject is prepared, its questions find pages by their words.</p>
      )}
      {error && <p className="lib-error" role="alert">{error}</p>}
    </section>
  );
}
