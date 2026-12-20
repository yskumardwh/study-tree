import { useCallback, useEffect, useRef, useState } from "react";
import type { ExamKind, Material, MaterialPage, Subject } from "@study-tree/contracts";
import { api, bookPageUrl, uploadBook } from "./api.ts";
import { FindInBooks } from "./FindInBooks.tsx";
import { SmartSearchPanel } from "./SmartSearchPanel.tsx";
import { MyAnswerPanel } from "./MyAnswer.tsx";
import { MapPanel } from "./SubjectMap.tsx";
import { CoachPanel, PlanSection } from "./StudyPlan.tsx";
import { SyllabusPanel } from "./SyllabusPanel.tsx";

/**
 * Phase 1a slice 1 (16 Dec): your subjects and the books for each. A book is read into pages once, on this computer.
 * Nothing on this page calls Claude. Teaching from the books comes in later slices.
 */

const EXAM_WORDS: Record<ExamKind, string> = { university: "University exams", competitive: "Competitive exam" };

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const pagesText = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

/** "Book page 806 (PDF page 822)", or just the PDF page when the book's numbers are unknown. */
export function pageLabel(p: { pdfPage: number; printedPage: number | null }): string {
  return p.printedPage === null ? `PDF page ${p.pdfPage}` : `Page ${p.printedPage} (PDF page ${p.pdfPage})`;
}

/** onTeach (slice 4): Teach me this topic, which opens a new chat for it. */
export function LibraryPage(props: { onTeach?: (topicId: string) => void }) {
  const [subjects, setSubjects] = useState<Subject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** R5: Connect the ideas is on (the topics show their button). */
  const [mapOn, setMapOn] = useState(false);
  /** R6: Plan my study is on (subject cards show their plan). */
  const [coachOn, setCoachOn] = useState(false);
  useEffect(() => {
    api.subjectMap().then((s) => setMapOn(s.on), () => undefined);
    api.coach().then((s) => setCoachOn(s.on), () => undefined);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setSubjects((await api.library()).subjects);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  // While a book is being read, check again every second and a half.
  const busy = (subjects ?? []).some((s) => s.materials.some((m) => m.status === "reading" || m.status === "uploading"));
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(t);
  }, [busy, refresh]);

  return (
    <div className="topics-page library-page">
      <header className="t-head">
        <h1>My books</h1>
        <p>Your subjects and the books for each. Books stay on this computer. Adding a book makes no Claude calls.</p>
      </header>
      {error && <p className="lib-error" role="alert">{error}</p>}
      {subjects === null ? (
        <p className="t-empty">Loading…</p>
      ) : (
        <>
          {subjects.length === 0 && !adding && (
            <p className="t-empty">No subjects yet. Add a subject, then add its textbook as a PDF.</p>
          )}
          {subjects.map((s) => (
            <SubjectCard key={s.id} subject={s} onChanged={refresh} mapOn={mapOn} coachOn={coachOn} {...(props.onTeach ? { onTeach: props.onTeach } : {})} />
          ))}
          {subjects.length > 0 && <SmartSearchPanel subjects={subjects} />}
          {subjects.length > 0 && <MyAnswerPanel />}
          {subjects.length > 0 && <MapPanel onChange={setMapOn} />}
          {subjects.length > 0 && <CoachPanel onChange={setCoachOn} />}
          {adding ? (
            <SubjectForm
              title="Add a subject"
              onSave={async (body) => {
                await api.createSubject(body);
                setAdding(false);
                await refresh();
              }}
              onCancel={() => setAdding(false)}
            />
          ) : (
            <button type="button" className="lib-add" onClick={() => setAdding(true)}>
              + Add a subject
            </button>
          )}
        </>
      )}
    </div>
  );
}

function SubjectForm(props: {
  title: string;
  start?: Subject;
  onSave: (body: { name: string; examKind: ExamKind; examName: string | null; numericals: boolean }) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(props.start?.name ?? "");
  const [examKind, setExamKind] = useState<ExamKind>(props.start?.examKind ?? "university");
  const [examName, setExamName] = useState(props.start?.examName ?? "");
  const [numericals, setNumericals] = useState(props.start?.numericals ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) return setError("Give the subject a name.");
    setSaving(true);
    try {
      await props.onSave({ name: name.trim(), examKind, examName: examName.trim() || null, numericals });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };
  return (
    <form
      className="lib-form"
      aria-label={props.title}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2>{props.title}</h2>
      <label>
        Subject
        <input value={name} maxLength={80} placeholder="For example: Physiology" onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      <fieldset>
        <legend>Exam</legend>
        <label className="lib-choice">
          <input type="radio" name="exam-kind" checked={examKind === "university"} onChange={() => setExamKind("university")} />
          University exams (long and short answers)
        </label>
        <label className="lib-choice">
          <input type="radio" name="exam-kind" checked={examKind === "competitive"} onChange={() => setExamKind("competitive")} />
          Competitive exam (multiple choice)
        </label>
      </fieldset>
      <label>
        Exam name <span className="lib-optional">(optional)</span>
        <input value={examName} maxLength={80} placeholder="For example: First MBBS, or GATE" onChange={(e) => setExamName(e.target.value)} />
      </label>
      <label className="lib-choice">
        <input type="checkbox" checked={numericals} onChange={(e) => setNumericals(e.target.checked)} />
        This subject has numerical problems to solve
      </label>
      {error && <p className="lib-error" role="alert">{error}</p>}
      <div className="lib-buttons">
        <button type="submit" className="lib-go" disabled={saving}>
          {saving ? "Saving…" : props.start ? "Save" : "Add subject"}
        </button>
        <button type="button" onClick={props.onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function SubjectCard(props: { subject: Subject; onChanged: () => Promise<void>; mapOn: boolean; coachOn: boolean; onTeach?: (topicId: string) => void }) {
  const s = props.subject;
  const [editing, setEditing] = useState(false);
  const [addingBook, setAddingBook] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (editing) {
    return (
      <SubjectForm
        title={`Edit ${s.name}`}
        start={s}
        onSave={async (body) => {
          await api.updateSubject(s.id, body);
          setEditing(false);
          await props.onChanged();
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }
  const exam = [EXAM_WORDS[s.examKind], s.examName].filter(Boolean).join(": ");
  return (
    <section className="lib-subject" aria-label={s.name}>
      <header className="lib-subject-head">
        <div>
          <h2>{s.name}</h2>
          <p className="t-sub">
            {exam}
            {s.numericals ? ". Numerical problems" : ""}
          </p>
        </div>
        <div className="lib-buttons">
          <button type="button" onClick={() => setEditing(true)}>Edit</button>
          {removing ? (
            <span className="lib-confirm" role="group" aria-label={`Remove ${s.name}`}>
              Remove {s.name}{s.materials.length > 0 ? ` and its ${s.materials.length === 1 ? "book" : `${s.materials.length} books`}` : ""}?
              <button
                type="button"
                className="lib-danger"
                onClick={async () => {
                  try {
                    await api.removeSubject(s.id);
                    await props.onChanged();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                Remove
              </button>
              <button type="button" onClick={() => setRemoving(false)}>Keep</button>
            </span>
          ) : (
            <button type="button" onClick={() => setRemoving(true)}>Remove subject</button>
          )}
        </div>
      </header>
      {error && <p className="lib-error" role="alert">{error}</p>}
      <SyllabusPanel subject={s} onChanged={props.onChanged} mapOn={props.mapOn} {...(props.onTeach ? { onTeach: props.onTeach } : {})} />
      {props.coachOn && <PlanSection subject={s} />}
      {s.materials.some((m) => m.status === "ready") && <FindInBooks subject={s} />}
      <h3 className="lib-books-head">Books</h3>
      {s.materials.length === 0 && !addingBook && <p className="t-empty">No books yet.</p>}
      <ul className="lib-books">
        {s.materials.map((m) => (
          <BookRow key={m.id} material={m} onChanged={props.onChanged} />
        ))}
      </ul>
      {addingBook ? (
        <BookForm
          subject={s}
          onDone={async () => {
            setAddingBook(false);
            await props.onChanged();
          }}
          onCancel={() => setAddingBook(false)}
        />
      ) : (
        <button type="button" className="lib-add" onClick={() => setAddingBook(true)}>
          + Add a book (PDF)
        </button>
      )}
    </section>
  );
}

function BookForm(props: { subject: Subject; onDone: () => Promise<void>; onCancel: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [some, setSome] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    if (!file) return setError("Choose the book's PDF file.");
    const a = some && from ? Number(from) : undefined;
    const b = some && to ? Number(to) : undefined;
    if (some && !a && !b) return setError("Give the first and last PDF pages, or choose the whole book.");
    if (a && b && b < a) return setError("The last page comes before the first.");
    setError(null);
    setProgress(0);
    try {
      await uploadBook(props.subject.id, file, { name: name.trim() || undefined, from: a, to: b }, setProgress);
      await props.onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress(null);
    }
  };
  const uploading = progress !== null;
  return (
    <form
      className="lib-form"
      aria-label={`Add a book to ${props.subject.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <h2>Add a book to {props.subject.name}</h2>
      <label>
        PDF file
        <input
          type="file"
          accept="application/pdf,.pdf"
          disabled={uploading}
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            if (f && !name) setName(f.name.replace(/\.pdf$/i, ""));
          }}
        />
      </label>
      {file && <p className="t-sub">{sizeText(file.size)}</p>}
      <label>
        Book name
        <input value={name} maxLength={120} placeholder="For example: Guyton and Hall" disabled={uploading} onChange={(e) => setName(e.target.value)} />
      </label>
      <fieldset disabled={uploading}>
        <legend>Pages to read</legend>
        <label className="lib-choice">
          <input type="radio" name="book-pages" checked={!some} onChange={() => setSome(false)} />
          The whole book
        </label>
        <label className="lib-choice">
          <input type="radio" name="book-pages" checked={some} onChange={() => setSome(true)} />
          Only some pages, such as one chapter
        </label>
        {some && (
          <div className="lib-range">
            <label>
              From PDF page
              <input inputMode="numeric" value={from} onChange={(e) => setFrom(e.target.value.replace(/\D/g, ""))} />
            </label>
            <label>
              to
              <input inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value.replace(/\D/g, ""))} />
            </label>
            <p className="t-sub">Use the page numbers your PDF viewer shows, which can differ from the numbers printed in the book.</p>
          </div>
        )}
      </fieldset>
      {uploading && (
        <p className="lib-progress" role="status">
          Uploading… {Math.round((progress ?? 0) * 100)}%
          <progress max={1} value={progress ?? 0} />
        </p>
      )}
      {error && <p className="lib-error" role="alert">{error}</p>}
      <div className="lib-buttons">
        <button type="submit" className="lib-go" disabled={uploading}>Add book</button>
        <button type="button" onClick={props.onCancel} disabled={uploading}>Cancel</button>
      </div>
    </form>
  );
}

/** What has happened to a book, in a sentence or two. */
export function bookStatusText(m: Material): string {
  if (m.status === "uploading") return "Uploading…";
  if (m.status === "reading") return "Reading pages…";
  if (m.status !== "ready") return m.error ?? "This book could not be read.";
  const range = m.firstPdfPage !== null && m.lastPdfPage !== null ? ` (PDF pages ${m.firstPdfPage} to ${m.lastPdfPage})` : "";
  const numbers =
    m.pageOffset === null || m.firstPdfPage === null
      ? " The book's own page numbers were not found: references will use PDF page numbers until you set them."
      : ` PDF page ${firstNumbered(m)} is the book's page ${firstNumbered(m) + m.pageOffset}${m.offsetSource === "you" ? " (set by you)" : ""}.`;
  const practice = m.practicePages > 0 ? ` ${pagesText(m.practicePages)} of review questions and key terms ${m.practicePages === 1 ? "is" : "are"} kept apart from the teaching pages.` : "";
  return `${pagesText(m.pageCount)} read${range}.${numbers}${practice}`;
}

function BookRow(props: { material: Material; onChanged: () => Promise<void> }) {
  const m = props.material;
  const [open, setOpen] = useState<"pages" | "numbers" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [goTo, setGoTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ready = m.status === "ready";
  const bad = m.status === "scanned" || m.status === "failed";

  /** Opens the book at a page number printed in the book (or a PDF page when the numbers are unknown). */
  const openAt = () => {
    const n = Number(goTo);
    if (!n) return;
    const pdf = m.pageOffset === null ? n : n - m.pageOffset;
    if (pdf < 1) return setError(`Page ${n} comes before the start of the PDF.`);
    setError(null);
    window.open(bookPageUrl(m.id, pdf), "_blank", "noopener");
  };

  return (
    <li className={bad ? "lib-book bad" : "lib-book"} aria-label={m.name}>
      <div className="lib-book-head">
        <div>
          <h3>{m.name}</h3>
          <p className={bad ? "lib-status warn" : "lib-status"} role={m.status === "reading" ? "status" : undefined}>
            {bookStatusText(m)}
          </p>
          <p className="t-sub">
            {m.fileName}, {sizeText(m.bytes)}
          </p>
        </div>
        <div className="lib-buttons">
          {ready && (
            <>
              <button type="button" aria-expanded={open === "pages"} onClick={() => setOpen(open === "pages" ? null : "pages")}>
                Pages
              </button>
              <button type="button" aria-expanded={open === "numbers"} onClick={() => setOpen(open === "numbers" ? null : "numbers")}>
                Fix page numbers
              </button>
            </>
          )}
          {removing ? (
            <span className="lib-confirm" role="group" aria-label={`Remove ${m.name}`}>
              Remove this book and its file?
              <button
                type="button"
                className="lib-danger"
                onClick={async () => {
                  try {
                    await api.removeMaterial(m.id);
                    await props.onChanged();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                Remove
              </button>
              <button type="button" onClick={() => setRemoving(false)}>Keep</button>
            </span>
          ) : (
            m.status !== "uploading" && m.status !== "reading" && (
              <button type="button" onClick={() => setRemoving(true)}>Remove</button>
            )
          )}
        </div>
      </div>
      {ready && (
        <form
          className="lib-open"
          onSubmit={(e) => {
            e.preventDefault();
            openAt();
          }}
        >
          <label>
            Open the book at {m.pageOffset === null ? "PDF page" : "page"}
            <input inputMode="numeric" value={goTo} onChange={(e) => setGoTo(e.target.value.replace(/\D/g, ""))} />
          </label>
          <button type="submit">Open</button>
        </form>
      )}
      {error && <p className="lib-error" role="alert">{error}</p>}
      {open === "numbers" && <PageNumbersForm material={m} onDone={async () => { setOpen(null); await props.onChanged(); }} />}
      {open === "pages" && <PageList material={m} />}
    </li>
  );
}

/** The first page read that has a book page number: front matter before the book's page 1 has none. */
function firstNumbered(m: Material): number {
  const first = m.firstPdfPage ?? 1;
  return m.pageOffset === null ? first : Math.min(Math.max(first, 1 - m.pageOffset), m.lastPdfPage ?? first);
}

function PageNumbersForm(props: { material: Material; onDone: () => Promise<void> }) {
  const m = props.material;
  const [pdf, setPdf] = useState(String(firstNumbered(m)));
  const [printed, setPrinted] = useState(m.pageOffset !== null ? String(firstNumbered(m) + m.pageOffset) : "");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="lib-numbers"
      aria-label="Fix page numbers"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!Number(pdf) || !Number(printed)) return setError("Give both numbers.");
        try {
          await api.setPageNumbers(m.id, { pdfPage: Number(pdf), printedPage: Number(printed) });
          await props.onDone();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }}
    >
      <p>Open any page of the book, then tell the app which number is printed on it. Every page's number follows from that one.</p>
      <label>
        PDF page
        <input inputMode="numeric" value={pdf} onChange={(e) => setPdf(e.target.value.replace(/\D/g, ""))} />
      </label>
      <label>
        is the book's page
        <input inputMode="numeric" value={printed} onChange={(e) => setPrinted(e.target.value.replace(/\D/g, ""))} />
      </label>
      <button type="submit" className="lib-go">Save</button>
      {error && <p className="lib-error" role="alert">{error}</p>}
    </form>
  );
}

const FIRST_SHOWN = 200;

function PageList(props: { material: Material }) {
  const [pages, setPages] = useState<MaterialPage[] | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = props.material.id;
  const offset = props.material.pageOffset;
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    const key = `${id}:${offset}`;
    if (loaded.current === key) return;
    loaded.current = key;
    api.materialPages(id).then(
      (r) => setPages(r.pages),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [id, offset]);
  if (error) return <p className="lib-error" role="alert">{error}</p>;
  if (!pages) return <p className="t-sub">Loading pages…</p>;
  const shown = all ? pages : pages.slice(0, FIRST_SHOWN);
  return (
    <div className="lib-pages">
      <ol aria-label={`Pages of ${props.material.name}`}>
        {shown.map((p) => (
          <li key={p.pdfPage} className={p.practice ? "practice" : undefined}>
            <a href={bookPageUrl(id, p.pdfPage)} target="_blank" rel="noopener">
              {pageLabel(p)}
            </a>
            <span className="lib-tag">{p.practice ? "Review and practice" : ""}</span>
            <span className="lib-preview">{p.preview || "(no text on this page)"}</span>
          </li>
        ))}
      </ol>
      {pages.length > shown.length && (
        <button type="button" onClick={() => setAll(true)}>
          Show all {pages.length} pages
        </button>
      )}
    </div>
  );
}
