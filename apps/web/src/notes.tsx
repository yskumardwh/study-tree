import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Note } from "@study-tree/contracts";

/**
 * Main page E (11 Dec): your own notes on words in an answer. Writing it in your own words is how it sticks.
 * Beside the answer when there is room on the left, under it when there is not. No Claude calls.
 */

const quoteShort = (q: string) => {
  const s = q.replace(/\s+/g, " ").trim();
  return s.length > 48 ? `${s.slice(0, 46).trimEnd()}…` : s;
};

/** A small box to write in: Enter saves, Shift+Enter makes a new line, Esc cancels. */
export function NoteBox(props: {
  initial: string;
  saveLabel: string;
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [body, setBody] = useState(props.initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  async function save() {
    const text = body.trim();
    if (!text || saving) return;
    setSaving(true);
    setError(null);
    try {
      await props.onSave(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onCancel();
    }
  }
  return (
    <div className="note-box">
      <textarea
        ref={ref}
        aria-label="Your note"
        placeholder="In your own words…"
        value={body}
        maxLength={2000}
        rows={3}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={onKey}
      />
      {error && <p role="alert" className="note-error">{error}</p>}
      <div className="note-box-actions">
        <button type="button" className="note-save" disabled={!body.trim() || saving} onClick={() => void save()}>
          {props.saveLabel}
        </button>
        <button type="button" className="note-cancel" onClick={props.onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function NoteCard(props: {
  note: Note;
  onEdit: (note: Note, body: string) => Promise<void>;
  onDelete: (note: Note) => Promise<void>;
  onShow?: ((note: Note) => void) | undefined;
}) {
  const { note } = props;
  const [editing, setEditing] = useState(false);
  const [sure, setSure] = useState(false);
  return (
    <article className="note-card" aria-label="Your note" onMouseEnter={() => props.onShow?.(note)}>
      <button type="button" className="note-quote" title="Show these words in the answer" onClick={() => props.onShow?.(note)}>
        on “{quoteShort(note.quote)}”
      </button>
      {editing ? (
        <NoteBox
          initial={note.body}
          saveLabel="Save"
          onSave={async (body) => {
            await props.onEdit(note, body);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <p className="note-body">{note.body}</p>
          <div className="note-actions">
            {sure ? (
              <>
                <span>Delete this note?</span>
                <button type="button" className="note-del" onClick={() => void props.onDelete(note)}>Delete</button>
                <button type="button" onClick={() => setSure(false)}>Keep</button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => setEditing(true)}>Edit</button>
                <button type="button" onClick={() => setSure(true)}>Delete</button>
              </>
            )}
          </div>
        </>
      )}
    </article>
  );
}

/** The notes on one answer. */
export function AnswerNotes(props: {
  notes: Note[];
  onEdit: (note: Note, body: string) => Promise<void>;
  onDelete: (note: Note) => Promise<void>;
  onShow?: ((note: Note) => void) | undefined;
}) {
  if (props.notes.length === 0) return null;
  return (
    <div className="a-notes">
      {props.notes.map((n) => (
        <NoteCard key={n.id} note={n} onEdit={props.onEdit} onDelete={props.onDelete} onShow={props.onShow} />
      ))}
    </div>
  );
}
