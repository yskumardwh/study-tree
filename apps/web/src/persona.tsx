import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BACKGROUND_MAX, BUILT_IN_PERSONAS, DEFAULT_PERSONA_ID, GOAL_MAX, type Persona, type PersonaBody } from "@study-tree/contracts";
import { Icon } from "./Icon.tsx";

/**
 * Personas (11 Dec): who answers in a chat, your goal for it, and whether your background is sent.
 * Everything here is optional; with nothing changed a chat works as before.
 */

export interface Setup {
  personaId: string;
  goal: string;
  useBackground: boolean;
}

const WRITE_OWN = "__write-own";

export function allPersonas(own: Persona[] | undefined): Persona[] {
  return [...BUILT_IN_PERSONAS, ...(own ?? [])];
}

/** The name to show for a persona id; an answer may name one you deleted since. */
export function personaOf(list: Persona[], id: string | null): { name: string; emoji: string } {
  const p = list.find((x) => x.id === (id ?? DEFAULT_PERSONA_ID));
  return p ? { name: p.name, emoji: p.emoji } : { name: "a persona you deleted", emoji: "✨" };
}

export function sameSetup(a: Setup, b: Setup): boolean {
  return a.personaId === b.personaId && a.goal.trim() === b.goal.trim() && a.useBackground === b.useBackground;
}

/** The one line above the message box of a new chat (and inside "Answer as…" for a chat in progress). */
export function ChatSetup(p: {
  value: Setup;
  onChange: (next: Setup) => void;
  personas: Persona[];
  hasBackground: boolean;
  onWriteOwn: () => void;
  /** The "Answer as…" dialog stacks the fields. */
  stacked?: boolean;
}) {
  const id = useId();
  const own = p.personas.filter((x) => !x.builtIn);
  const current = p.personas.find((x) => x.id === p.value.personaId);
  return (
    <div className={p.stacked ? "chat-setup stacked" : "chat-setup"} role="group" aria-label="Who answers">
      <span className="cs-field">
        <label htmlFor={`${id}-p`}>Answer as</label>
        <select
          id={`${id}-p`}
          value={p.value.personaId}
          title={current?.blurb}
          onChange={(e) => {
            if (e.target.value === WRITE_OWN) p.onWriteOwn();
            else p.onChange({ ...p.value, personaId: e.target.value });
          }}
        >
          <optgroup label="Built in">
            {p.personas.filter((x) => x.builtIn).map((x) => (
              <option key={x.id} value={x.id}>{x.emoji} {x.name}</option>
            ))}
          </optgroup>
          {own.length > 0 && (
            <optgroup label="Yours">
              {own.map((x) => <option key={x.id} value={x.id}>{x.emoji} {x.name}</option>)}
            </optgroup>
          )}
          <option value={WRITE_OWN}>＋ Write your own…</option>
        </select>
      </span>
      <span className="cs-field cs-goal">
        <label htmlFor={`${id}-g`}>Goal</label>
        <input
          id={`${id}-g`}
          value={p.value.goal}
          maxLength={GOAL_MAX}
          placeholder={'optional, e.g. "new to this, explain basics"'}
          onChange={(e) => p.onChange({ ...p.value, goal: e.target.value })}
        />
      </span>
      {p.hasBackground && (
        <label className="cs-bg" title="Send your background (About you) with this chat's questions">
          <input
            type="checkbox"
            checked={p.value.useBackground}
            onChange={(e) => p.onChange({ ...p.value, useBackground: e.target.checked })}
          />
          Use my background
        </label>
      )}
      {current && !p.stacked && <span className="cs-blurb">{current.blurb}</span>}
    </div>
  );
}

/** A small modal: Esc or the shade closes it. */
export function Dialog(p: { label: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>("input, textarea, select, button");
    first?.focus();
  }, []);
  return (
    <div className="p-shade" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div
        ref={ref}
        className={p.wide ? "p-dialog wide" : "p-dialog"}
        role="dialog"
        aria-modal="true"
        aria-label={p.label}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            p.onClose();
          }
        }}
      >
        {p.children}
      </div>
    </div>
  );
}

/** Write your own persona, or change one of yours. */
export function PersonaForm(p: {
  persona?: Persona | undefined;
  onSave: (body: PersonaBody) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(p.persona?.name ?? "");
  const [emoji, setEmoji] = useState(p.persona?.emoji ?? "");
  const [role, setRole] = useState(p.persona?.role ?? "");
  const [how, setHow] = useState(p.persona?.how ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const ready = name.trim() !== "" && role.trim() !== "";

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await p.onSave({ name: name.trim(), emoji: emoji.trim(), role: role.trim(), how: how.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the persona.");
      setSaving(false);
    }
  }

  return (
    <Dialog label={p.persona ? "Edit persona" : "Your own persona"} onClose={p.onClose}>
      <form className="p-form" onSubmit={(e) => void save(e)}>
        <h2>{p.persona ? "Edit persona" : "Your own persona"}</h2>
        <div className="p-row">
          <label className="p-name">
            Name
            <input value={name} maxLength={60} placeholder="Principal Automation Architect" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="p-emoji">
            Emoji
            <input value={emoji} maxLength={16} placeholder="✨" onChange={(e) => setEmoji(e.target.value)} />
          </label>
        </div>
        <label>
          Who is answering
          <textarea
            value={role}
            maxLength={300}
            rows={2}
            placeholder="a principal automation architect who has built test platforms for large teams"
            onChange={(e) => setRole(e.target.value)}
          />
        </label>
        <p className="p-hint">A role, not a real named person.</p>
        <label>
          How to answer <span className="p-opt">(optional)</span>
          <textarea
            value={how}
            maxLength={600}
            rows={3}
            placeholder="Give trade-offs, not one answer. Point out risks I didn't ask about."
            onChange={(e) => setHow(e.target.value)}
          />
        </label>
        <p className="p-hint">The app always adds its own rules: plain words, honest about what it is not sure of.</p>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="p-actions">
          <button type="button" onClick={p.onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!ready || saving}>Save persona</button>
        </div>
      </form>
    </Dialog>
  );
}

/** About you: your background (set once) and your own personas. */
export function AboutYou(p: {
  background: string;
  personas: Persona[];
  onSaveBackground: (text: string) => Promise<void>;
  onNewPersona: () => void;
  onEditPersona: (persona: Persona) => void;
  onDeletePersona: (persona: Persona) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(p.background);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const own = p.personas.filter((x) => !x.builtIn);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await p.onSaveBackground(text.trim());
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    }
  }

  return (
    <Dialog label="About you" onClose={p.onClose} wide>
      <form className="p-form" onSubmit={(e) => void save(e)}>
        <h2>About you</h2>
        <label>
          Your background
          <textarea
            value={text}
            maxLength={BACKGROUND_MAX}
            rows={3}
            placeholder="Senior SDET, 10 years in testing. Strong in Playwright and TypeScript."
            onChange={(e) => {
              setText(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <p className="p-hint">
          Stays the same in every chat, and the AI uses it only when it helps. Your goal goes in each chat instead.{" "}
          <span className="p-count">{text.length} / {BACKGROUND_MAX}</span>
        </p>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="p-actions">
          {saved && <span className="p-saved" role="status">Saved</span>}
          <button type="submit" className="primary" disabled={text.trim() === p.background}>Save</button>
        </div>
      </form>

      <section className="p-own" aria-label="Your personas">
        <h3>Your personas</h3>
        {own.length === 0 && <p className="p-hint">None yet. Write one for a role you often want, like an architect or an examiner.</p>}
        <ul>
          {own.map((x) => (
            <li key={x.id}>
              <span className="p-who"><span aria-hidden="true">{x.emoji}</span> {x.name}<small>{x.blurb}</small></span>
              {deleting === x.id ? (
                <span className="p-confirm" role="group" aria-label={`Delete ${x.name}?`}>
                  Delete? Chats using it go back to Friendly teacher.
                  <button type="button" className="danger" onClick={() => void p.onDeletePersona(x).then(() => setDeleting(null))}>Delete</button>
                  <button type="button" onClick={() => setDeleting(null)}>Keep</button>
                </span>
              ) : (
                <span className="p-row-tools">
                  <button type="button" aria-label={`Edit ${x.name}`} onClick={() => p.onEditPersona(x)}>Edit</button>
                  <button type="button" aria-label={`Delete ${x.name}`} onClick={() => setDeleting(x.id)}>Delete</button>
                </span>
              )}
            </li>
          ))}
        </ul>
        <div className="p-actions">
          <button type="button" onClick={p.onNewPersona}><Icon name="plus" /> New persona</button>
          <button type="button" onClick={p.onClose}>Close</button>
        </div>
      </section>
    </Dialog>
  );
}

/** "⋯ → Answer as…": change who answers in a chat in progress. Applies to the next answers. */
export function AnswerAs(p: {
  value: Setup;
  /** A persona you just wrote from this dialog: picked for you. */
  pick?: string | null;
  personas: Persona[];
  hasBackground: boolean;
  onWriteOwn: () => void;
  onSave: (next: Setup) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(p.value);
  useEffect(() => {
    if (p.pick) setDraft((d) => ({ ...d, personaId: p.pick! }));
  }, [p.pick]);
  return (
    <Dialog label="Answer as" onClose={p.onClose}>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          void p.onSave(draft);
        }}
      >
        <h2>Who answers in this chat</h2>
        <ChatSetup value={draft} onChange={setDraft} personas={p.personas} hasBackground={p.hasBackground} onWriteOwn={p.onWriteOwn} stacked />
        <p className="p-hint">Changes apply to the next answers. Earlier answers stay as they are.</p>
        <div className="p-actions">
          <button type="button" onClick={p.onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={sameSetup(draft, p.value)}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Asked once, on a new chat, when you have not written your background yet. */
export function AboutCard(p: { onWrite: () => void; onSkip: () => void }) {
  return (
    <div className="about-card" role="note" aria-label="About you">
      <p>
        <b>Tell the AI a little about you</b>, so answers fit you. Your background only, like your job and what you
        already know. You can change it any time.
      </p>
      <span className="about-actions">
        <button type="button" className="primary" onClick={p.onWrite}>Write it</button>
        <button type="button" onClick={p.onSkip}>Skip</button>
      </span>
    </div>
  );
}
