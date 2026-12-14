import type { KeyPoints } from "@study-tree/contracts";

/**
 * Notes (13 Dec): "What I learned" as a note with fixed headings: Gist, Key points, Exact, Still open, and Refs
 * (the words you highlighted, and the deeper side chats whose learning is in it; made by the app, not Claude).
 * Empty headings are left out. Key points made before notes show as a plain list.
 */
export function NoteView(props: {
  note: KeyPoints;
  /** The words highlighted to start this side chat (Refs). */
  quote?: string | null;
  /** Open a deeper side chat named under Refs. */
  onOpen?: (threadId: string) => void;
  /** Smaller headings, for lists of many notes (Revision). */
  compact?: boolean;
}) {
  const n = props.note;
  const H = props.compact ? "h5" : "h4";
  if (n.gist === null && n.exact.length === 0 && n.open.length === 0) {
    return <ul className="note-points" aria-label="Key points">{n.points.map((p, i) => <li key={i}>{p}</li>)}</ul>;
  }
  return (
    <div className={`note-view${props.compact ? " compact" : ""}`}>
      {n.gist && (
        <>
          <H>Gist</H>
          <p className="note-gist">{n.gist}</p>
        </>
      )}
      {n.points.length > 0 && (
        <>
          <H>Key points</H>
          <ul className="note-points" aria-label="Key points">{n.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </>
      )}
      {n.exact.length > 0 && (
        <>
          <H>Exact</H>
          <ul className="note-exact" aria-label="Exact">{n.exact.map((p, i) => <li key={i}><code>{p}</code></li>)}</ul>
        </>
      )}
      {n.open.length > 0 && (
        <>
          <H>Still open</H>
          <ul className="note-open" aria-label="Still open">{n.open.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </>
      )}
      {(n.from.length > 0 || props.quote) && (
        <>
          <H>Refs</H>
          <ul className="note-from" aria-label="Refs">
            {props.quote && <li>Highlighted: “{props.quote.replace(/\s+/g, " ").trim().slice(0, 160)}”</li>}
            {n.from.map((f) => (
              <li key={f.threadId}>
                {props.onOpen ? (
                  <button type="button" className="linkish" onClick={() => props.onOpen?.(f.threadId)}>Side chat: {f.title}</button>
                ) : (
                  <>Side chat: {f.title}</>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {n.notFound.length > 0 && (
        <p className="note-notfound" title="The app checks every exact value against the side chat. These were not in it, so they were left out.">
          Not found in the chat, left out: {n.notFound.join("; ")}
        </p>
      )}
    </div>
  );
}
