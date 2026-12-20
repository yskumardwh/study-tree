import { useEffect, useState } from "react";
import { CHECKS_TO_PASS, SYLLABUS_MAX, type CallUsage, type Material, type Subject, type SyllabusTopic, type TopicPage } from "@study-tree/contracts";
import { api, bookPageUrl } from "./api.ts";
import { dollarsOf, dollarsText, priceOf } from "./cost.ts";
import { MapDialog } from "./SubjectMap.tsx";

/**
 * Phase 1a slice 2 (16 Dec): a subject's syllabus as topics, and the pages that teach each topic.
 * Making topics is one Sonnet call (about a cent); linking is Haiku, one small call per 150 pages. Both ask first.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "made with claude-sonnet-5-5, about $0.01", or nothing for fake answers. */
function costLine(u: CallUsage | null): string | null {
  if (!u || !u.model) return null;
  const d = dollarsOf([u]);
  return d === null ? `made with ${u.model}` : `made with ${u.model}, ${dollarsText(d)}`;
}

/** What linking will roughly cost: about 130 tokens a page plus the topic list per batch, at Haiku's price. */
export function linkEstimate(subject: Subject): number {
  const pages = subject.materials.filter((m) => m.status === "ready").reduce((n, m) => n + m.pageCount - m.practicePages, 0);
  const batches = Math.max(1, Math.ceil(pages / 150));
  const input = pages * 130 + batches * (subject.topics.length * 15 + 300);
  const output = batches * subject.topics.length * 12;
  const p = priceOf("claude-haiku-5-5")!;
  return (input * p.input + output * p.output) / 1_000_000;
}

export function SyllabusPanel(props: { subject: Subject; onChanged: () => Promise<void>; mapOn?: boolean; onTeach?: (topicId: string) => void }) {
  const s = props.subject;
  const [mode, setMode] = useState<"view" | "syllabus" | "edit">("view");
  const [asking, setAsking] = useState(false);
  const [linking, setLinking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ready = s.materials.filter((m) => m.status === "ready");

  if (mode === "syllabus") {
    return (
      <SyllabusForm
        subject={s}
        onDone={async (made) => {
          setMode("view");
          setSaid(made);
          await props.onChanged();
        }}
        onCancel={() => setMode("view")}
      />
    );
  }
  if (mode === "edit") {
    return (
      <TopicsEditor
        subject={s}
        onDone={async () => {
          setMode("view");
          setSaid("Topics saved.");
          await props.onChanged();
        }}
        onCancel={() => setMode("view")}
      />
    );
  }

  const link = async () => {
    setLinking(true);
    setError(null);
    try {
      const done = (await api.linkTopics(s.id)).subject;
      const linked = done.topics.filter((t) => t.pages.length > 0).length;
      setSaid(`${plural(linked, "topic")} of ${done.topics.length} linked to pages. Check them, and fix any that are wrong.`);
      setAsking(false);
      await props.onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLinking(false);
    }
  };

  const units = groupByUnit(s.topics);
  const made = costLine(s.syllabusUsage);
  const linkedCost = costLine(s.linkUsage);
  return (
    <div className="syl" aria-label={`${s.name} syllabus`} role="group">
      <div className="syl-head">
        <h3>Syllabus</h3>
        {s.topics.length > 0 ? (
          <>
            <p className="t-sub">
              {plural(s.topics.length, "topic")}.
              {made ? ` Topics ${made}.` : ""}
              {linkedCost ? ` Pages ${linkedCost.replace("made", "linked")}.` : ""}
            </p>
            <Progress topics={s.topics} />
          </>
        ) : (
          <p className="t-sub">Add the syllabus, and study tree lists its topics in order, ready to link to your books.</p>
        )}
        <div className="lib-buttons">
          {s.topics.length > 0 && <button type="button" onClick={() => setMode("edit")}>Edit topics</button>}
          {s.topics.length > 0 && ready.length > 0 && !asking && (
            <button type="button" onClick={() => setAsking(true)}>Link topics to pages</button>
          )}
          <button type="button" className={s.hasSyllabus ? undefined : "lib-add"} onClick={() => setMode("syllabus")}>
            {s.hasSyllabus ? "Change the syllabus" : "+ Add the syllabus"}
          </button>
        </div>
      </div>
      {asking && (
        <div className="t-ask" role="group" aria-label="Link topics to pages">
          <p>
            Claude Haiku reads the headings and first lines of each page in {plural(ready.length, "book")} and picks the pages for each
            topic: {dollarsText(linkEstimate(s))} (an estimate). Pages you chose yourself stay as they are.
          </p>
          <button type="button" className="t-go" disabled={linking} onClick={() => void link()}>
            {linking ? "Linking…" : "Link topics"}
          </button>
          <button type="button" disabled={linking} onClick={() => setAsking(false)}>Cancel</button>
        </div>
      )}
      {said && <p className="t-said" role="status">{said}</p>}
      {error && <p className="lib-error" role="alert">{error}</p>}
      {s.topics.length > 0 && s.materials.length === 0 && <p className="t-sub">Add a book below to link these topics to its pages.</p>}
      {units.map(([unit, topics], g) => (
        <section key={`${g}:${unit ?? ""}`} className="syl-unit" aria-label={unit ?? "Topics"}>
          {unit && <h4>{unit}</h4>}
          {/* Numbered straight through the syllabus, as in Edit topics. */}
          <ol className="syl-topics" start={units.slice(0, g).reduce((n, [, ts]) => n + ts.length, 0) + 1}>
            {topics.map((t) => (
              <TopicRow key={t.id} topic={t} subject={s} onChanged={props.onChanged} mapOn={props.mapOn ?? false} {...(props.onTeach ? { onTeach: props.onTeach } : {})} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** Topics under their units, keeping the syllabus order (a unit that comes back later starts a new group). */
function groupByUnit(topics: SyllabusTopic[]): [string | null, SyllabusTopic[]][] {
  const groups: [string | null, SyllabusTopic[]][] = [];
  for (const t of topics) {
    const last = groups.at(-1);
    if (last && last[0] === t.unit) last[1].push(t);
    else groups.push([t.unit, [t]]);
  }
  return groups;
}

/**
 * Phase 1a slice 5 (16 Dec): how far the subject has come, and what is left before the exam.
 * A topic is taught after its lesson, checked after enough right answers or a passed test, revised after revision.
 */
function Progress(props: { topics: SyllabusTopic[] }) {
  const count = (st: SyllabusTopic["status"]) => props.topics.filter((t) => t.status === st).length;
  const done = { revised: count("revised"), checked: count("checked"), taught: count("taught"), not_started: count("not_started") };
  const total = props.topics.length;
  const toTeach = done.not_started;
  const toCheck = toTeach + done.taught;
  const toRevise = total - done.revised;
  const said = (["revised", "checked", "taught", "not_started"] as const)
    .filter((st) => done[st] > 0)
    .map((st) => `${done[st]} ${STATUS_WORDS[st].toLowerCase()}`)
    .join(", ");
  const left = [toTeach && `teach ${toTeach}`, toCheck && `check ${toCheck}`, toRevise && `revise ${toRevise}`].filter(Boolean).join(", ");
  return (
    <div className="syl-progress">
      <div className="syl-bar" role="img" aria-label={`Progress: ${said}`}>
        {(["revised", "checked", "taught"] as const).map((st) =>
          done[st] > 0 ? <span key={st} className={`seg ${st}`} style={{ flexGrow: done[st] }} /> : null,
        )}
        {done.not_started > 0 && <span className="seg not_started" style={{ flexGrow: done.not_started }} />}
      </div>
      <p className="syl-left">
        {left ? <>Still to do before the exam: {left}.</> : <>Every topic is revised.</>}
        <span className="syl-said"> ({said})</span>
      </p>
    </div>
  );
}

const STATUS_WORDS: Record<SyllabusTopic["status"], string> = {
  not_started: "Not started",
  taught: "Taught",
  checked: "Checked",
  revised: "Revised",
};

/** "p. 806", or "PDF p. 822" when the book's numbers are unknown; with the book's name when the subject has several. */
function pageChip(p: TopicPage, books: Material[]): string {
  const page = p.printedPage === null ? `PDF p. ${p.pdfPage}` : `p. ${p.printedPage}`;
  if (books.length < 2) return page;
  const book = books.find((b) => b.id === p.materialId);
  return book ? `${book.name}, ${page}` : page;
}

function TopicRow(props: { topic: SyllabusTopic; subject: Subject; onChanged: () => Promise<void>; mapOn: boolean; onTeach?: (topicId: string) => void }) {
  const t = props.topic;
  const [editing, setEditing] = useState(false);
  const [mapping, setMapping] = useState(false);
  return (
    <li className="syl-topic" aria-label={t.title}>
      <div className="syl-topic-line">
        <span className="syl-title">{t.title}</span>
        <span className={`syl-status ${t.status}`}>{STATUS_WORDS[t.status]}</span>
        {t.checksRight > 0 && (t.status === "not_started" || t.status === "taught") && (
          <span className="syl-checks" data-tip={`Answer ${CHECKS_TO_PASS} Check yourself questions right in this topic's chats, or pass a Test me, and it counts as checked.`}>
            {t.checksRight} of {CHECKS_TO_PASS} right
          </span>
        )}
        {props.onTeach && (
          <button
            type="button"
            className="syl-teach"
            aria-label={`Teach me ${t.title}`}
            data-tip={t.pages.length ? "A new chat that teaches this topic from its pages (Claude Sonnet, about 2 cents)" : "No pages linked yet: Claude teaches from the best pages it finds"}
            onClick={() => props.onTeach?.(t.id)}
          >
            Teach me
          </button>
        )}
        {props.mapOn && t.pages.length > 0 && (
          <button
            type="button"
            className="syl-teach"
            aria-label={`Connect the ideas of ${t.title}`}
            data-tip="See this topic's main ideas and link them; each link is checked against your book"
            onClick={() => setMapping(true)}
          >
            Connect ideas
          </button>
        )}
        {mapping && <MapDialog topicId={t.id} title={t.title} onClose={() => setMapping(false)} />}
      </div>
      <div className="syl-pages">
        {t.pages.length === 0 ? (
          <span className="syl-none">No pages yet</span>
        ) : (
          t.pages.map((p) => (
            <a
              key={`${p.materialId}:${p.pdfPage}`}
              className={p.source === "you" ? "syl-page yours" : "syl-page"}
              href={bookPageUrl(p.materialId, p.pdfPage)}
              target="_blank"
              rel="noopener"
              title={p.source === "you" ? "Chosen by you" : "Linked by Claude"}
            >
              {pageChip(p, props.subject.materials)}
            </a>
          ))
        )}
        {props.subject.materials.some((m) => m.status === "ready") && !editing && (
          <button type="button" className="syl-fix" onClick={() => setEditing(true)} aria-label={`Change the pages for ${t.title}`}>
            Change pages
          </button>
        )}
      </div>
      {editing && (
        <TopicPagesEditor
          topic={t}
          subject={props.subject}
          onDone={async () => {
            setEditing(false);
            await props.onChanged();
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </li>
  );
}

/** Choose a topic's pages: remove any, add one by the page number printed in the book. */
function TopicPagesEditor(props: { topic: SyllabusTopic; subject: Subject; onDone: () => Promise<void>; onCancel: () => void }) {
  const books = props.subject.materials.filter((m) => m.status === "ready");
  const [pages, setPages] = useState(props.topic.pages.map((p) => ({ materialId: p.materialId, pdfPage: p.pdfPage })));
  const [book, setBook] = useState(books[0]?.id ?? "");
  const [number, setNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const chosen = books.find((b) => b.id === book);
  const label = (p: { materialId: string; pdfPage: number }) => {
    const m = books.find((b) => b.id === p.materialId);
    const printed = m && m.pageOffset !== null ? p.pdfPage + m.pageOffset : null;
    return pageChip({ ...p, printedPage: printed !== null && printed >= 1 ? printed : null, source: "you" }, props.subject.materials);
  };
  const add = () => {
    const n = Number(number);
    if (!chosen || !n) return;
    const pdf = chosen.pageOffset === null ? n : n - chosen.pageOffset;
    if (chosen.firstPdfPage === null || chosen.lastPdfPage === null || pdf < chosen.firstPdfPage || pdf > chosen.lastPdfPage) {
      return setError(`Page ${n} is not among the pages read from ${chosen.name}.`);
    }
    setError(null);
    if (!pages.some((p) => p.materialId === chosen.id && p.pdfPage === pdf)) setPages([...pages, { materialId: chosen.id, pdfPage: pdf }]);
    setNumber("");
  };
  const save = async () => {
    try {
      await api.setTopicPages(props.topic.id, { pages });
      await props.onDone();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div className="syl-edit-pages" role="group" aria-label={`Pages for ${props.topic.title}`}>
      <div className="syl-pages">
        {pages.length === 0 && <span className="syl-none">No pages</span>}
        {pages.map((p) => (
          <span key={`${p.materialId}:${p.pdfPage}`} className="syl-page yours">
            {label(p)}
            <button type="button" aria-label={`Remove ${label(p)}`} onClick={() => setPages(pages.filter((q) => q !== p))}>
              ×
            </button>
          </span>
        ))}
      </div>
      <form
        className="lib-open"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        {books.length > 1 && (
          <label>
            Book
            <select value={book} onChange={(e) => setBook(e.target.value)}>
              {books.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Add {chosen?.pageOffset === null ? "PDF page" : "page"}
          <input inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))} />
        </label>
        <button type="submit">Add</button>
      </form>
      {error && <p className="lib-error" role="alert">{error}</p>}
      <div className="lib-buttons">
        <button type="button" className="lib-go" onClick={() => void save()}>Save pages</button>
        <button type="button" onClick={props.onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Paste the syllabus, or take its text from a PDF; then one Claude call makes the topics. */
function SyllabusForm(props: { subject: Subject; onDone: (said: string) => Promise<void>; onCancel: () => void }) {
  const s = props.subject;
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState(!s.hasSyllabus);
  const [reading, setReading] = useState(false);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Changing the syllabus starts from the text you gave last time.
  useEffect(() => {
    if (!s.hasSyllabus) return;
    let live = true;
    api.syllabusText(s.id).then(
      (r) => live && (setText(r.text), setLoaded(true)),
      () => live && setLoaded(true),
    );
    return () => {
      live = false;
    };
  }, [s.id, s.hasSyllabus]);
  const fromPdf = async (file: File) => {
    setReading(true);
    setError(null);
    try {
      setText((await api.syllabusFromPdf(file)).text);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReading(false);
    }
  };
  const make = async () => {
    if (!text.trim()) return setError("Paste the syllabus first, or take it from a PDF.");
    setMaking(true);
    setError(null);
    try {
      const done = (await api.makeTopics(s.id, { text })).subject;
      await props.onDone(`${plural(done.topics.length, "topic")} made from the syllabus. Edit any that are wrong, then link them to your books.`);
    } catch (e) {
      setError(errorText(e));
      setMaking(false);
    }
  };
  return (
    <form
      className="lib-form syl-form"
      aria-label={`Syllabus for ${s.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void make();
      }}
    >
      <h2>Syllabus for {s.name}</h2>
      <label>
        Take the text from a PDF <span className="lib-optional">(optional)</span>
        <input type="file" accept="application/pdf,.pdf" disabled={reading || making} onChange={(e) => e.target.files?.[0] && void fromPdf(e.target.files[0])} />
      </label>
      {reading && <p className="t-sub" role="status">Reading the PDF…</p>}
      <label>
        Syllabus text
        <textarea
          value={text}
          rows={12}
          maxLength={SYLLABUS_MAX}
          disabled={!loaded || making}
          placeholder={"Paste the syllabus here, unit by unit. For example:\nUnit 1 Blood\nHaemoglobin\nBlood groups"}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <p className="t-sub">
        Leave out what is not a topic, such as marks and book lists; Claude skips them anyway. Making topics is one Claude Sonnet
        call, about a cent.
        {s.topics.length > 0 ? ` The ${plural(s.topics.length, "topic")} you have now, and their pages, are replaced.` : ""}
      </p>
      {error && <p className="lib-error" role="alert">{error}</p>}
      <div className="lib-buttons">
        <button type="submit" className="lib-go" disabled={making || reading || !loaded}>
          {making ? "Making topics…" : "Make topics"}
        </button>
        <button type="button" onClick={props.onCancel} disabled={making}>Cancel</button>
      </div>
    </form>
  );
}

interface Draft {
  key: string;
  id?: string;
  unit: string;
  title: string;
  from: string[];
}

/** Rename, reorder, add, remove, split and merge topics. Nothing is saved until Save. */
function TopicsEditor(props: { subject: Subject; onDone: () => Promise<void>; onCancel: () => void }) {
  const [rows, setRows] = useState<Draft[]>(() =>
    props.subject.topics.map((t) => ({ key: t.id, id: t.id, unit: t.unit ?? "", title: t.title, from: [] })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  let made = 0;
  const fresh = () => `new-${Date.now()}-${made++}`;
  const update = (i: number, change: Partial<Draft>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setRows(next);
  };
  const split = (i: number) => {
    const r = rows[i]!;
    const copy: Draft = { key: fresh(), unit: r.unit, title: `${r.title} (part 2)`, from: r.id ? [r.id] : [...r.from] };
    setRows([...rows.slice(0, i + 1), copy, ...rows.slice(i + 1)]);
  };
  const mergeNext = (i: number) => {
    const a = rows[i]!;
    const b = rows[i + 1];
    if (!b) return;
    const merged: Draft = { ...a, title: `${a.title}; ${b.title}`.slice(0, 160), from: [...a.from, ...(b.id ? [b.id] : []), ...b.from] };
    setRows([...rows.slice(0, i), merged, ...rows.slice(i + 2)]);
  };
  const save = async () => {
    if (rows.some((r) => !r.title.trim())) return setError("Every topic needs a name.");
    setSaving(true);
    try {
      await api.saveTopics(props.subject.id, {
        topics: rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), unit: r.unit.trim() || null, title: r.title.trim(), ...(r.from.length ? { from: r.from } : {}) })),
      });
      await props.onDone();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  return (
    <div className="syl-editor" role="group" aria-label={`Edit topics of ${props.subject.name}`}>
      <h3>Edit topics</h3>
      <p className="t-sub">Changes are saved when you press Save. A merged topic keeps the pages of both.</p>
      <ol>
        {rows.map((r, i) => (
          <li key={r.key}>
            <input
              className="syl-unit-input"
              aria-label={`Unit of topic ${i + 1}`}
              placeholder="Unit"
              value={r.unit}
              maxLength={120}
              onChange={(e) => update(i, { unit: e.target.value })}
            />
            <input aria-label={`Topic ${i + 1}`} value={r.title} maxLength={160} onChange={(e) => update(i, { title: e.target.value })} />
            <span className="syl-row-buttons">
              <button type="button" aria-label={`Move topic ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button type="button" aria-label={`Move topic ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button>
              <button type="button" onClick={() => split(i)} aria-label={`Split topic ${i + 1}`}>Split</button>
              <button type="button" disabled={i === rows.length - 1} onClick={() => mergeNext(i)} aria-label={`Merge topic ${i + 1} with the next`}>
                Merge with next
              </button>
              <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove topic ${i + 1}`}>Remove</button>
            </span>
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="lib-add"
        onClick={() => setRows([...rows, { key: fresh(), unit: rows.at(-1)?.unit ?? "", title: "", from: [] }])}
      >
        + Add a topic
      </button>
      {error && <p className="lib-error" role="alert">{error}</p>}
      <div className="lib-buttons">
        <button type="button" className="lib-go" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
        <button type="button" disabled={saving} onClick={props.onCancel}>Cancel</button>
      </div>
    </div>
  );
}
