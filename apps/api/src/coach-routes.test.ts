import { rmSync } from "node:fs";
import { CoachTurnOut, SavedPlanResponse } from "@study-tree/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider } from "./provider.ts";
import { Store } from "./store.ts";

/** R6 step 4 (20 Dec 2026): Plan my study's routes, with the scripted fake coach. */

let db: Db;
let library: Library;
let app: ReturnType<typeof buildApp>;
beforeEach(async () => {
  db = await openDb("memory");
  library = new Library(db, materialDirFrom({}, "memory"));
  app = buildApp({ provider: new FakeProvider(), store: new Store(db), library });
  await db.exec(`
    INSERT INTO subjects (id, name, exam_kind) VALUES ('s1', 'Physiology', 'university');
    INSERT INTO syllabus_topics (id, subject_id, position, title, source) VALUES
      ('a', 's1', 0, 'Heart anatomy', 'ai'), ('b', 's1', 1, 'Cardiac cycle', 'ai'), ('c', 's1', 2, 'Blood pressure', 'ai');
  `);
});
afterEach(async () => {
  await library.idle();
  await app.close();
  await db.close();
  rmSync(library.dir, { recursive: true, force: true });
});

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const ask = (body: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/subjects/s1/plan", payload: body });

describe("R6 Plan my study", () => {
  it("is off until switched on", async () => {
    expect((await app.inject({ method: "GET", url: "/api/coach" })).json()).toEqual({ on: false });
    const off = await ask({ examDate: day(10), minutesPerDay: 60, daysOff: [] });
    expect(off.statusCode).toBe(409);
    expect((await app.inject({ method: "PUT", url: "/api/coach", payload: { on: true } })).json()).toEqual({ on: true });
  });

  it("plans, waits for approval, saves on yes; a change comes back as a new plan first", async () => {
    await app.inject({ method: "PUT", url: "/api/coach", payload: { on: true } });
    const first = CoachTurnOut.parse((await ask({ examDate: day(10), minutesPerDay: 60, daysOff: [] })).json());
    expect(first.status).toBe("waiting");
    expect(first.message).toBe("Here is your plan, in syllabus order.");
    expect(first.plan!.days[0]!.date).toBe(day(0));
    expect(SavedPlanResponse.parse((await app.inject({ method: "GET", url: "/api/subjects/s1/plan" })).json()).plan).toBeNull();

    const changed = CoachTurnOut.parse((await app.inject({ method: "POST", url: `/api/coach/runs/${first.runId}`, payload: { change: "Fewer topics on Mondays" } })).json());
    expect(changed).toMatchObject({ status: "waiting", message: "I made the plan again as you asked." });
    const saved = CoachTurnOut.parse((await app.inject({ method: "POST", url: `/api/coach/runs/${first.runId}`, payload: { approve: true } })).json());
    expect(saved.status).toBe("saved");

    const got = SavedPlanResponse.parse((await app.inject({ method: "GET", url: "/api/subjects/s1/plan" })).json());
    expect(got.plan).toMatchObject({ minutesPerDay: 60, summary: "I made the plan again as you asked.", missed: [] });
    expect((await app.inject({ method: "POST", url: `/api/coach/runs/${first.runId}`, payload: { approve: true } })).statusCode).toBe(410);
  });

  it("refuses a past exam date, bad minutes and a subject with no topics", async () => {
    await app.inject({ method: "PUT", url: "/api/coach", payload: { on: true } });
    expect((await ask({ examDate: day(0), minutesPerDay: 60, daysOff: [] })).json().error).toBe("The exam date must be after today.");
    expect((await ask({ examDate: day(5), minutesPerDay: 5, daysOff: [] })).json().error).toBe("Plan at least 10 minutes a day.");
    await db.exec("DELETE FROM syllabus_topics");
    expect((await ask({ examDate: day(5), minutesPerDay: 60, daysOff: [] })).json().error).toContain("no syllabus topics");
  });

  it("says how many minutes a day would fit every topic, when some are left out", async () => {
    await app.inject({ method: "PUT", url: "/api/coach", payload: { on: true } });
    const t = CoachTurnOut.parse((await ask({ examDate: day(2), minutesPerDay: 40, daysOff: [] })).json());
    expect(t.plan!.dropped.length).toBeGreaterThan(0);
    expect(t.minutesToFitAll).toBe(80); // day 1: two new topics (80); day 2: two revisions and the third (60)
  });

  it("lists planned topics that were missed (still not started, planned before today)", async () => {
    const plan = { days: [{ date: day(-2), items: [{ kind: "new", topicId: "a", title: "Heart anatomy", minutes: 40 }], minutes: 40 }, { date: day(-1), items: [{ kind: "new", topicId: "b", title: "Cardiac cycle", minutes: 40 }], minutes: 40 }], dropped: [], bufferFrom: null, notes: [] };
    await library.coach.savePlan({ subjectId: "s1", examDate: day(5), minutesPerDay: 60, daysOff: [], plan: plan as never, summary: "old", model: "fake" });
    await db.exec("UPDATE syllabus_topics SET status = 'taught' WHERE id = 'a'");
    const got = SavedPlanResponse.parse((await app.inject({ method: "GET", url: "/api/subjects/s1/plan" })).json());
    expect(got.plan!.missed).toEqual([{ id: "b", title: "Cardiac cycle", date: day(-1) }]);
  });

  it("downloads the saved plan as a calendar file", async () => {
    expect((await app.inject({ method: "GET", url: "/api/subjects/s1/plan.ics" })).statusCode).toBe(404);
    await app.inject({ method: "PUT", url: "/api/coach", payload: { on: true } });
    const t = CoachTurnOut.parse((await ask({ examDate: day(5), minutesPerDay: 60, daysOff: [] })).json());
    await app.inject({ method: "POST", url: `/api/coach/runs/${t.runId}`, payload: { approve: true } });
    const res = await app.inject({ method: "GET", url: "/api/subjects/s1/plan.ics" });
    expect(res.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expect(res.headers["content-disposition"]).toContain('filename="Study plan - Physiology.ics"');
    expect(res.body).toContain(`DTSTART;VALUE=DATE:${day(0).replace(/-/g, "")}`);
    expect(res.body).toContain("SUMMARY:Exam: Physiology");
  });

  it("downloads a topic's notes: its chats with the student's notes, then its revision cards", async () => {
    await db.exec(`
      INSERT INTO conversations (id, title, subject_id, topic_id) VALUES ('cv', 'Teach me: Heart anatomy', 's1', 'a');
      INSERT INTO threads (id, conversation_id, kind, title) VALUES ('th', 'cv', 'main', 'Teach me: Heart anatomy');
      INSERT INTO messages (id, thread_id, role, content, status, created_at) VALUES
        ('q', 'th', 'user', 'Teach me Heart anatomy', 'complete', '2026-12-20T10:00:00Z'),
        ('m', 'th', 'assistant', 'The heart has four chambers.\n\n## Chambers\n\nTwo atria.\n\n~~~\n# not a heading\n~~~', 'complete', '2026-12-20T10:00:01Z');
      INSERT INTO notes (id, conversation_id, message_id, start_at, end_at, quote, body) VALUES ('n', 'cv', 'm', 0, 9, 'four chambers', 'Two atria, two ventricles.');
      INSERT INTO map_ideas (id, topic_id, position, name, meaning) VALUES ('i1', 'a', 0, 'Atria', 'Upper chambers'), ('i2', 'a', 1, 'Ventricles', 'Lower chambers');
      INSERT INTO map_links (id, topic_id, from_idea, to_idea, type, made_by, verdict, page_label) VALUES ('l', 'a', 'i1', 'i2', 'leads to', 'you', 'supported', 'Heart PDF p. 3');
    `);
    const res = await app.inject({ method: "GET", url: "/api/topics/a/notes.md" });
    expect(res.headers["content-type"]).toBe("text/markdown; charset=utf-8");
    expect(res.headers["content-disposition"]).toContain('filename="Physiology - Heart anatomy.md"');
    const md = res.body;
    expect(md.startsWith("# Heart anatomy\n")).toBe(true);
    expect(md).toContain("## Teach me: Heart anatomy");
    expect(md).toContain("### 1. Teach me Heart anatomy");
    expect(md).toContain("The heart has four chambers.");
    expect(md).toContain("\n#### Chambers\n"); // the answer's heading, below its question's (###)
    expect(md).toContain("\n# not a heading\n"); // code untouched
    expect(md).toContain("**Your note** on “four chambers”: Two atria, two ventricles.");
    expect(md).toContain("## Revision cards");
    expect(md.indexOf("## Revision cards")).toBeGreaterThan(md.indexOf("four chambers."));
    expect((await app.inject({ method: "GET", url: "/api/topics/b/notes.md" })).body).toContain("No chats on this topic yet.");
  });
});
