import { useState } from "react";
import type { RunningNote } from "@study-tree/contracts";
import { api } from "./api.ts";

/**
 * Long chats (13 Dec): "Notes so far: covers questions 1–13". When older messages leave what Claude is sent in full,
 * Claude folds them into this note, and it goes with every answer. Open it to read it; edit it to fix anything.
 */
export function RunningNoteBar(props: { threadId: string; note: RunningNote; onChange: (note: RunningNote) => void }) {
  const n = props.note;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (draft === null) return;
    setBusy(true);
    setError(null);
    try {
      const { runningNote } = await api.editRunningNote(props.threadId, fromText(draft));
      if (runningNote) props.onChange(runningNote);
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const covers = n.coversQuestions === 1 ? "question 1" : `questions 1–${n.coversQuestions}`;
  return (
    <section className="run-note" aria-label="Notes so far">
      <button type="button" className="run-note-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        title="Claude keeps notes on the earlier part of this chat and reads them with every answer">
        <span className="run-note-ic" aria-hidden="true">✎</span>
        Notes so far: covers {covers}{n.edited ? " · edited by you" : ""}
        <span aria-hidden="true">{open ? " ▴" : " ▾"}</span>
      </button>
      {open && draft === null && (
        <div className="run-note-body">
          <p className="run-note-why">
            Older messages are no longer sent word for word. Claude reads these notes instead, and can open an earlier
            question when it needs the details.
          </p>
          {n.gist && (<><h4>Gist</h4><p>{n.gist}</p></>)}
          {n.points.length > 0 && (<><h4>Key points</h4><ul aria-label="Key points">{n.points.map((p, i) => <li key={i}>{p}</li>)}</ul></>)}
          {n.exact.length > 0 && (<><h4>Exact</h4><ul aria-label="Exact" className="note-exact">{n.exact.map((p, i) => <li key={i}><code>{p}</code></li>)}</ul></>)}
          {n.open.length > 0 && (<><h4>Still open</h4><ul aria-label="Still open">{n.open.map((p, i) => <li key={i}>{p}</li>)}</ul></>)}
          {n.notFound.length > 0 && (
            <p className="note-notfound">Not found in the chat, left out: {n.notFound.join("; ")}</p>
          )}
          <div className="run-note-acts">
            <button type="button" className="ghost-btn" onClick={() => setDraft(toText(n))}>Edit</button>
          </div>
        </div>
      )}
      {open && draft !== null && (
        <div className="run-note-body">
          <label className="run-note-label" htmlFor={`rn-${props.threadId}`}>
            Edit the notes. Keep the headings; one point per line, starting with “- ”.
          </label>
          <textarea id={`rn-${props.threadId}`} className="run-note-edit" value={draft} rows={14}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDraft(null);
              }
            }} />
          <div className="run-note-acts">
            <button type="button" className="ghost-btn" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save notes"}</button>
            <button type="button" className="ghost-btn" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
          </div>
          {error && <p role="alert" className="error">{error}</p>}
        </div>
      )}
    </section>
  );
}

const HEADS = ["Gist", "Key points", "Exact", "Still open"] as const;

export function toText(n: Pick<RunningNote, "gist" | "points" | "exact" | "open">): string {
  return [
    `Gist:\n${n.gist}`,
    `Key points:\n${n.points.map((p) => `- ${p}`).join("\n")}`,
    `Exact:\n${n.exact.map((p) => `- ${p}`).join("\n")}`,
    `Still open:\n${n.open.map((p) => `- ${p}`).join("\n")}`,
  ].join("\n\n");
}

/** Reads the edited text back: lines under each heading; "- " starts a point. */
export function fromText(text: string): { gist: string; points: string[]; exact: string[]; open: string[] } {
  const parts: Record<(typeof HEADS)[number], string[]> = { Gist: [], "Key points": [], Exact: [], "Still open": [] };
  let at: (typeof HEADS)[number] = "Gist";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const head = HEADS.find((h) => line.toLowerCase().replace(/:$/, "") === h.toLowerCase());
    if (head) {
      at = head;
      continue;
    }
    if (line) parts[at].push(line.replace(/^[-•*]\s*/, ""));
  }
  return {
    gist: parts.Gist.join(" ").slice(0, 600),
    points: parts["Key points"].slice(0, 20),
    exact: parts.Exact.slice(0, 20),
    open: parts["Still open"].slice(0, 10),
  };
}
