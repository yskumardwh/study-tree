import { useState } from "react";
import type { BookSearchResponse, Subject } from "@study-tree/contracts";
import { api, bookPageUrl } from "./api.ts";
import { dollarsOf, dollarsText } from "./cost.ts";

/**
 * Phase 1a slice 3 (16 Dec): "Find in my books". A word search over the subject's read books, review pages left out.
 * Free. With "Also look for textbook terms", Claude Haiku first adds the textbook words for the question (a tiny cost),
 * which helps with everyday words and other languages.
 */
export function FindInBooks(props: { subject: Subject }) {
  const s = props.subject;
  const [query, setQuery] = useState("");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(BookSearchResponse & { query: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const several = s.materials.filter((m) => m.status === "ready").length > 1;

  const find = async () => {
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      setResult({ ...(await api.searchBooks(s.id, { query: q, ...(terms ? { terms: true } : {}) })), query: q });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cost = result?.usage?.model ? dollarsOf([result.usage]) : null;
  return (
    <section className="find" aria-label="Find in my books">
      <form
        className="find-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <label>
          Find in my books
          <input
            type="search"
            value={query}
            maxLength={500}
            placeholder="A word, a term or a question"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button type="submit" disabled={busy || !query.trim()}>{busy ? "Finding…" : "Find"}</button>
        <label className="find-terms">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          Also look for textbook terms (Claude Haiku, under $0.01)
        </label>
      </form>
      {error && <p className="lib-error" role="alert">{error}</p>}
      {result && (
        <div className="find-results" role="region" aria-label="Pages found">
          <p className="t-sub" role="status">
            {result.hits.length === 0
              ? `No page has these words. ${result.searched} pages searched; review and key-term pages are left out.`
              : `Best ${result.hits.length === 1 ? "page" : `${result.hits.length} pages`} of ${result.searched} for “${result.query}”.`}
            {result.terms && result.terms.length > 0 && ` Also looked for: ${result.terms.join(", ")}.`}
            {result.terms && result.terms.length === 0 && " Claude found no other textbook terms."}
            {cost !== null && ` ${dollarsText(cost)}.`}
          </p>
          {result.termsError && <p className="lib-error" role="alert">{result.termsError}</p>}
          <ol className="find-hits">
            {result.hits.map((h) => {
              const page = h.printedPage === null ? `PDF page ${h.pdfPage}` : `Page ${h.printedPage}`;
              return (
                <li key={`${h.materialId}:${h.pdfPage}`}>
                  <a href={bookPageUrl(h.materialId, h.pdfPage)} target="_blank" rel="noopener" className="find-page">
                    {several ? `${h.bookName}, ${page.toLowerCase()}` : page}
                  </a>
                  <p className="find-snippet">
                    {h.snippet.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
                  </p>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
