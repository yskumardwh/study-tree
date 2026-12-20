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
});
