import { useCallback, useEffect, useState } from "react";
import type { CoachTurnOut, GoogleSentResponse, GoogleStatus, PlanBody, PlanItemOut, SavedPlanOut, StudyPlanOut, Subject } from "@study-tree/contracts";
import { api } from "./api.ts";
import { Dialog } from "./persona.tsx";

/**
 * R6 the exam coach (20 Dec 2026): "Plan my study" on a subject. The student gives the exam date, minutes a day and
 * days off; the coach (Claude Haiku) picks the order, the app lays out the days and the spaced revision, and the plan
 * waits for the student's yes (or a change) before it is saved. A saved plan shows today's study and any planned
 * topics the student missed, with a way to replan from today.
 * Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md.
 */

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dayName = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The setting, on the My books page beside the others. */
export function CoachPanel(props: { onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.coach().then((s) => setOn(s.on), (e: unknown) => setError(errorText(e)));
  }, []);
  if (on === null && !error) return null;
  return (
    <section className="lib-smart" aria-label="Plan my study">
      <div className="lib-smart-head">
        <h2>Plan my study</h2>
        <label className="lib-check">
          <input
            type="checkbox"
            checked={on ?? false}
            onChange={async (e) => {
              setError(null);
              try {
                const s = await api.setCoach(e.target.checked);
                setOn(s.on);
                props.onChange?.(s.on);
              } catch (err) {
                setError(errorText(err));
              }
            }}
          />
          On
        </label>
      </div>
      <p className="t-sub">
        On a subject with a syllabus, give your exam date and the time you have: a coach plans each day until the exam,
        with weak topics and spaced revision first. You check the plan before it is saved. A plan is about a tenth of a
        cent (Claude Haiku); your topic names and progress go to Claude.
      </p>
      {error && <p className="lib-error" role="alert">{error}</p>}
    </section>
  );
}

function ItemText(props: { item: PlanItemOut }) {
  const x = props.item;
  if (x.kind === "new") return <><span className="plan-kind plan-new">Learn</span> {x.title}</>;
  if (x.kind === "revise") return <><span className="plan-kind plan-revise">Revise</span> {x.title}</>;
  return <><span className="plan-kind plan-buffer">Practise</span> Past papers and your weakest topics</>;
}

/** The plan day by day. */
export function PlanDays(props: { plan: StudyPlanOut; today?: string }) {
  return (
    <ol className="plan-days" aria-label="Plan by day">
      {props.plan.days.map((d) => (
        <li key={d.date} className={d.date === props.today ? "plan-day plan-today" : "plan-day"}>
          <div className="plan-date">
            {dayName(d.date)}
            {d.date === props.today && <span className="plan-today-tag"> Today</span>}
            <span className="plan-min">{d.minutes} min</span>
          </div>
          <ul>
            {d.items.map((x, i) => (
              <li key={i}><ItemText item={x} /></li>
            ))}
            {d.items.length === 0 && <li className="plan-free">Nothing due: a free day, or catch up.</li>}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function Dropped(props: { plan: StudyPlanOut; minutesToFitAll?: number | null }) {
  const { dropped } = props.plan;
  if (!dropped.length) return null;
  return (
    <div className="plan-dropped" role="note">
      <p>
        <strong>{plural(dropped.length, "topic")} did not fit before the exam:</strong> {dropped.map((d) => d.title).join(", ")}.
      </p>
      {props.minutesToFitAll ? (
        <p>All of them fit at {props.minutesToFitAll} minutes a day.</p>
      ) : props.minutesToFitAll === null ? (
        <p>They don&apos;t fit even at 10 hours a day: ask the coach which to leave out.</p>
      ) : null}
    </div>
  );
}

/** The subject card's plan: today's study, missed topics, the whole plan, and making a new one. */
export function PlanSection(props: { subject: Subject }) {
  const s = props.subject;
  const [saved, setSaved] = useState<{ plan: SavedPlanOut | null; today: string } | null>(null);
  const [open, setOpen] = useState<null | "new" | "replan">(null);
  const [whole, setWhole] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [sent, setSent] = useState<GoogleSentResponse | null>(null);
  const load = useCallback(() => {
    api.studyPlan(s.id).then(setSaved, (e: unknown) => setError(errorText(e)));
    api.google().then(setGoogle, () => undefined);
    api.googleSent(s.id).then(setSent, () => undefined);
  }, [s.id]);
  useEffect(load, [load]);
  if (!s.topics.length) return null;
  const plan = saved?.plan ?? null;
  const today = saved?.today ?? "";
  const todayDay = plan?.plan.days.find((d) => d.date === today);
  const next = plan?.plan.days.find((d) => d.date > today);
  const over = plan ? plan.examDate <= today : false;
  return (
    <section className="plan" aria-label={`Study plan for ${s.name}`}>
      <div className="plan-head">
        <h3>Study plan</h3>
        <button type="button" className={plan ? undefined : "map-primary"} onClick={() => setOpen("new")} aria-label={`${plan ? "Make a new study plan" : "Plan my study"} for ${s.name}`}>
          {plan ? "Make a new plan" : "Plan my study"}
        </button>
      </div>
      {error && <p className="lib-error" role="alert">{error}</p>}
      {saved && !plan && <p className="t-sub">No plan yet. Give your exam date and the time you have, and the coach plans each day.</p>}
      {plan && (
        <>
          <p className="t-sub">
            Exam on {dayName(plan.examDate)}. {plan.minutesPerDay} minutes a day{plan.daysOff.length ? `, not on ${plan.daysOff.map((d) => WEEKDAYS[d]).join(", ")}` : ""}.
          </p>
          {plan.missed.length > 0 && !over && (
            <div className="plan-missed" role="alert">
              <p>
                You missed {plural(plan.missed.length, "planned topic")}: {plan.missed.map((m) => m.title).join(", ")}.
              </p>
              <button type="button" className="map-primary" onClick={() => setOpen("replan")}>Replan from today</button>
            </div>
          )}
          {over ? (
            <p className="t-sub">The exam day has passed. Make a new plan for your next exam.</p>
          ) : (
            <div className="plan-now">
              <h4>{todayDay ? "Today" : next ? `Next: ${dayName(next.date)}` : "Nothing more is planned"}</h4>
              {(todayDay ?? next) && (
                <ul>
                  {(todayDay ?? next)!.items.map((x, i) => (
                    <li key={i}><ItemText item={x} /></li>
                  ))}
                  {(todayDay ?? next)!.items.length === 0 && <li className="plan-free">Nothing due: a free day, or catch up.</li>}
                </ul>
              )}
            </div>
          )}
          <div className="plan-links">
            <button type="button" className="plan-link" aria-expanded={whole} onClick={() => setWhole(!whole)}>
              {whole ? "Hide the whole plan" : `See the whole plan (${plural(plan.plan.days.length, "day")})`}
            </button>
            <a className="plan-link" href={`/api/subjects/${s.id}/plan.ics`} download>Download for your calendar (.ics)</a>
          </div>
          {whole && (
            <>
              <p className="plan-said">{plan.summary}</p>
              <Dropped plan={plan.plan} />
              <PlanDays plan={plan.plan} today={today} />
            </>
          )}
        </>
      )}
      {google?.configured && <GoogleRow subject={s} plan={plan} google={google} sent={sent} onChanged={load} />}
      <TopicNotes subject={s} google={google?.connected ? sent : null} onSent={load} />
      {open && (
        <PlanDialog
          subject={s}
          start={plan && open === "replan" ? { examDate: plan.examDate, minutesPerDay: plan.minutesPerDay, daysOff: plan.daysOff, note: "I missed some planned days. Please replan from today." } : plan ? { examDate: plan.examDate, minutesPerDay: plan.minutesPerDay, daysOff: plan.daysOff } : null}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            load();
          }}
        />
      )}
    </section>
  );
}

/** Step 5: each learned topic's notes (its chats and revision cards) as a Markdown file to keep. */
function TopicNotes(props: { subject: Subject; google: GoogleSentResponse | null; onSent: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const learned = props.subject.topics.filter((t) => t.status !== "not_started");
  if (!learned.length) return null;
  return (
    <div className="plan-notes">
      <h4>Notes to keep</h4>
      <p className="t-sub">
        Each topic&apos;s chats, your notes and its revision cards, as a file you can read without the app (Markdown)
        {props.google ? ", or as a Google Doc in your Drive" : ""}.
      </p>
      <ul>
        {learned.map((t) => {
          const inDrive = props.google?.notes.find((n) => n.topicId === t.id);
          return (
            <li key={t.id} className="plan-note-row">
              <a href={`/api/topics/${t.id}/notes.md`} download aria-label={`Download the notes of ${t.title}`}>{t.title}</a>
              {props.google && (
                <button
                  type="button"
                  className="plan-drive"
                  disabled={busy !== null}
                  aria-label={`${inDrive ? "Save again" : "Save"} the notes of ${t.title} to Google Drive`}
                  onClick={async () => {
                    setBusy(t.id);
                    setError(null);
                    try {
                      await api.notesToDrive(t.id);
                      props.onSent();
                    } catch (e) {
                      setError(errorText(e));
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {busy === t.id ? "Saving…" : inDrive ? "Save again to Drive" : "Save to Drive"}
                </button>
              )}
              {inDrive?.link && <a className="plan-drive-link" href={inDrive.link} target="_blank" rel="noreferrer">Open in Drive</a>}
            </li>
          );
        })}
      </ul>
      {error && <p className="lib-error" role="alert">{error}</p>}
    </div>
  );
}

/**
 * Step 7: Google. Connect (Google's own sign-in page), then put the saved plan in Google Calendar after saying
 * exactly what will be added; sending again warns that it adds a second copy.
 */
function GoogleRow(props: { subject: Subject; plan: SavedPlanOut | null; google: GoogleStatus; sent: GoogleSentResponse | null; onChanged: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const back = new URLSearchParams(window.location.search);
  const [returned] = useState(() => (back.get("google") === "connected" ? "Google is connected." : back.get("google") === "failed" ? back.get("reason") ?? "Google sign-in failed." : null));
  useEffect(() => {
    if (back.has("google")) window.history.replaceState(null, "", window.location.pathname);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { plan, sent } = props;
  const events = plan ? plan.plan.days.filter((d) => d.items.length).length + 1 : 0;
  const sentThis = plan && sent?.plan && sent.plan.approvedAt === plan.approvedAt ? sent.plan : null;
  const sentOld = plan && sent?.plan && sent.plan.approvedAt !== plan.approvedAt ? sent.plan : null;
  return (
    <div className="plan-google" aria-label="Google Calendar and Drive" role="group">
      {returned && <p className={back.get("google") === "failed" ? "lib-error" : "plan-ok"} role="status">{returned}</p>}
      {!props.google.connected ? (
        <p className="plan-google-line">
          <a className="plan-link" href="/api/google/connect">Connect Google Calendar and Drive</a>
          <span className="t-sub"> Google asks you to allow study tree to add calendar events and to make files in your Drive (only the files it makes).</span>
        </p>
      ) : (
        <>
          {plan && !confirm && (
            <p className="plan-google-line">
              <button type="button" onClick={() => setConfirm(true)} disabled={busy}>
                {sentThis ? "Put it in Google Calendar again" : "Put this plan in Google Calendar"}
              </button>
              {sentThis && (
                <span className="t-sub">
                  {" "}In your calendar since {dayName(sentThis.at.slice(0, 10))}{sentThis.link && <> (<a href={sentThis.link} target="_blank" rel="noreferrer">open</a>)</>}.
                </span>
              )}
            </p>
          )}
          {plan && confirm && (
            <div className="plan-confirm" role="group" aria-label="Add the plan to Google Calendar">
              <p>
                This adds {plural(events, "all-day event")} to your main Google Calendar, from {dayName(plan.plan.days.find((d) => d.items.length)?.date ?? plan.examDate)} to the exam on {dayName(plan.examDate)}: one for each study day, with what to study, and one for the exam. They show as free, with no reminders.
                {sentThis ? " Your calendar already has this plan: this adds a second copy." : ""}
                {sentOld ? " Your calendar still has the events of your previous plan; delete those in Google Calendar if you don't want them." : ""}
              </p>
              <button
                type="button"
                className="map-primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  setSaid(null);
                  try {
                    const r = await api.planToCalendar(props.subject.id);
                    if (r.error) setError(r.error);
                    else setSaid(`Added ${plural(r.added, "event")} to your Google Calendar.`);
                    setConfirm(false);
                    props.onChanged();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Adding…" : `Yes, add ${plural(events, "event")}`}
              </button>{" "}
              <button type="button" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
            </div>
          )}
          {said && <p className="plan-ok" role="status">{said}</p>}
          <button
            type="button"
            className="plan-link"
            onClick={async () => {
              setError(null);
              try {
                await api.disconnectGoogle();
                props.onChanged();
              } catch (e) {
                setError(errorText(e));
              }
            }}
          >
            Disconnect Google
          </button>
        </>
      )}
      {error && <p className="lib-error" role="alert">{error}</p>}
    </div>
  );
}

/** Ask the coach, then approve the plan or ask for a change. */
export function PlanDialog(props: { subject: Subject; start: PlanBody | null; onClose: () => void; onSaved: () => void }) {
  const [examDate, setExamDate] = useState(props.start?.examDate ?? "");
  const [minutes, setMinutes] = useState(String(props.start?.minutesPerDay ?? 60));
  const [daysOff, setDaysOff] = useState<number[]>(props.start?.daysOff ?? []);
  const [note, setNote] = useState(props.start?.note ?? "");
  const [turn, setTurn] = useState<CoachTurnOut | null>(null);
  const [change, setChange] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const title = `Plan my study: ${props.subject.name}`;

  const run = async (what: string, f: () => Promise<CoachTurnOut>) => {
    setBusy(what);
    setError(null);
    try {
      const t = await f();
      if (t.status === "saved") return props.onSaved();
      setTurn(t);
      if (t.status === "ended") setError(t.message || "The coach stopped without a plan. Please try again.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog label={title} onClose={props.onClose} wide>
      <div className="map-dialog plan-dialog">
        <div className="map-head-row">
          <h2>{title}</h2>
          <button type="button" className="map-close" onClick={props.onClose}>Close</button>
        </div>
        {!turn || turn.status === "ended" ? (
          <form
            className="plan-form"
            onSubmit={(e) => {
              e.preventDefault();
              const body: PlanBody = { examDate, minutesPerDay: Number(minutes), daysOff, ...(note.trim() ? { note: note.trim() } : {}) };
              void run("plan", () => api.makeStudyPlan(props.subject.id, body));
            }}
          >
            <label>
              Exam date
              <input type="date" required value={examDate} onChange={(e) => setExamDate(e.target.value)} />
            </label>
            <label>
              Minutes a day
              <input type="number" min={10} max={600} step={5} required value={minutes} onChange={(e) => setMinutes(e.target.value)} />
            </label>
            <fieldset>
              <legend>Days off</legend>
              {WEEKDAYS.map((w, i) => (
                <label key={w} className="plan-dayoff">
                  <input type="checkbox" checked={daysOff.includes(i)} onChange={(e) => setDaysOff(e.target.checked ? [...daysOff, i].sort() : daysOff.filter((d) => d !== i))} />
                  {w}
                </label>
              ))}
            </fieldset>
            <label className="plan-note">
              Anything the coach should know (optional)
              <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: the heart chapter is half the exam." />
            </label>
            <div className="plan-actions">
              <button type="submit" className="map-primary" disabled={busy !== null}>{busy === "plan" ? "The coach is planning…" : "Make my plan"}</button>
              <span className="t-sub">Claude Haiku, about a tenth of a cent.</span>
            </div>
          </form>
        ) : (
          <>
            <p className="plan-said" aria-label="The coach says">{turn.message}</p>
            {turn.plan && <Dropped plan={turn.plan} minutesToFitAll={turn.minutesToFitAll} />}
            {turn.plan && <PlanDays plan={turn.plan} />}
            <div className="plan-actions">
              <button type="button" className="map-primary" disabled={busy !== null} onClick={() => run("approve", () => api.answerStudyPlan(turn.runId, { approve: true }))}>
                {busy === "approve" ? "Saving…" : "Approve and save"}
              </button>
              <span className="t-sub">Nothing is saved until you approve.</span>
            </div>
            <form
              className="plan-change"
              onSubmit={(e) => {
                e.preventDefault();
                void run("change", () => api.answerStudyPlan(turn.runId, { change }));
              }}
            >
              <label>
                Or ask for a change
                <input value={change} maxLength={500} onChange={(e) => setChange(e.target.value)} placeholder="For example: I can do 90 minutes on Saturdays." />
              </label>
              <button type="submit" disabled={busy !== null || change.trim().length < 3}>{busy === "change" ? "The coach is replanning…" : "Ask for the change"}</button>
            </form>
          </>
        )}
        {error && <p className="lib-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
