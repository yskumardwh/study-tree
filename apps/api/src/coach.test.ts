import { FakeToolCallingModel } from "langchain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Coach, COACH_MODEL_CALLS, CoachLimitError, CoachRunGone } from "./coach.ts";
import { CoachStore } from "./coach-store.ts";
import { openDb, type Db } from "./db.ts";

/**
 * R6 step 2 (20 Dec 2026): the coach's wiring with LangChain's fake model: no network, nothing bought. The fake
 * model makes the tool calls we script; the tools, the approval pause and the saving are the real ones.
 */

let db: Db;
let store: CoachStore;
const TODAY = "2026-12-21";

beforeEach(async () => {
  db = await openDb("memory");
  store = new CoachStore(db);
  await db.exec(`
    INSERT INTO subjects (id, name, exam_kind) VALUES ('s1', 'Physiology', 'university');
    INSERT INTO syllabus_topics (id, subject_id, position, unit, title, source, status, checks_right, taught_at) VALUES
      ('a', 's1', 0, 'Heart', 'Heart anatomy', 'ai', 'checked', 3, '2026-12-19T10:00:00Z'),
      ('b', 's1', 1, 'Heart', 'Conduction system', 'ai', 'taught', 0, '2026-12-20T10:00:00Z'),
      ('c', 's1', 2, 'Heart', 'Cardiac cycle', 'ai', 'not_started', 0, NULL),
      ('d', 's1', 3, 'Vessels', 'Blood pressure', 'ai', 'not_started', 0, NULL);
    INSERT INTO conversations (id, title, subject_id, topic_id) VALUES ('cv', 'Heart anatomy', 's1', 'a');
    INSERT INTO threads (id, conversation_id, kind, title) VALUES ('th', 'cv', 'main', 'Heart anatomy');
    INSERT INTO messages (id, thread_id, role, content, status, context_info) VALUES ('m', 'th', 'assistant', 'checked', 'complete',
      '{"myAnswer": {"claims": [{"verdict": "contradicts"}, {"verdict": "supported"}]}}');
  `);
});
afterEach(async () => {
  await db.close();
});

const coachWith = (toolCalls: { name: string; args: Record<string, unknown>; id: string }[][], dailyUsd?: number) =>
  new Coach({
    store,
    model: () => new FakeToolCallingModel({ toolCalls }),
    modelName: "fake",
    prices: [0.1e-6, 0.5e-6],
    today: () => TODAY,
    ...(dailyUsd !== undefined ? { dailyUsd } : {}),
  });

const PLAN = { examDate: "2027-01-04", minutesPerDay: 60, daysOff: [0], order: ["d", "c"] };

describe("R6 exam coach", () => {
  it("reads progress with the reasons a topic is weak and when it was learned", async () => {
    const p = await store.progress("s1");
    expect(p.map((t) => [t.id, t.weak, t.learnedOn ?? null])).toEqual([
      ["a", true, "2026-12-19"],
      ["b", true, "2026-12-20"],
      ["c", false, null],
      ["d", false, null],
    ]);
    expect(p[0]!.weakBecause).toEqual(["1 point in Check my answer contradicted the book"]);
    expect(p[1]!.weakBecause).toEqual(["taught but not yet checked"]);
  });

  it("makes a plan in the coach's order and stops for approval: nothing is saved until the student says yes", async () => {
    const coach = coachWith([
      [{ name: "read_progress", args: {}, id: "1" }],
      [{ name: "make_plan", args: PLAN, id: "2" }],
      [{ name: "save_plan", args: { summary: "Blood pressure first, then the cardiac cycle." }, id: "3" }],
      [],
    ]);
    const turn = await coach.start("s1", { examDate: PLAN.examDate, minutesPerDay: 60, daysOff: [0] });
    expect(turn.status).toBe("waiting");
    expect(turn.message).toBe("Blood pressure first, then the cardiac cycle.");
    const news = turn.draft!.plan.days.flatMap((d) => d.items.filter((x) => x.kind === "new").map((x) => x.topicId));
    expect(news).toEqual(["d", "c"]);
    expect(turn.draft!.plan.days[0]!.date).toBe(TODAY);
    expect(await store.plan("s1")).toBeNull();

    const done = await coach.answer(turn.runId, { approve: true });
    expect(done.status).toBe("saved");
    const saved = await store.plan("s1");
    expect(saved).toMatchObject({ examDate: "2027-01-04", minutesPerDay: 60, daysOff: [0], summary: "Blood pressure first, then the cardiac cycle.", model: "fake" });
    await expect(coach.answer(turn.runId, { approve: true })).rejects.toBeInstanceOf(CoachRunGone);
  });

  it("a change goes back to the coach, which makes a new plan and asks again", async () => {
    const coach = coachWith([
      [{ name: "read_progress", args: {}, id: "1" }],
      [{ name: "make_plan", args: PLAN, id: "2" }],
      [{ name: "save_plan", args: { summary: "First try." }, id: "3" }],
      [{ name: "make_plan", args: { ...PLAN, minutesPerDay: 90 }, id: "4" }],
      [{ name: "save_plan", args: { summary: "Now 90 minutes a day." }, id: "5" }],
      [],
    ]);
    const first = await coach.start("s1", { examDate: PLAN.examDate, minutesPerDay: 60, daysOff: [0] });
    const again = await coach.answer(first.runId, { change: "I can do 90 minutes" });
    expect(again.status).toBe("waiting");
    expect(again.message).toBe("Now 90 minutes a day.");
    expect(again.draft!.input.minutesPerDay).toBe(90);
    expect(await store.plan("s1")).toBeNull();
  });

  it("a coach that asks for approval before making a plan is sent back to make one", async () => {
    const coach = coachWith([
      [{ name: "save_plan", args: { summary: "A plan I made up." }, id: "1" }],
      [{ name: "make_plan", args: PLAN, id: "2" }],
      [{ name: "save_plan", args: { summary: "The real plan." }, id: "3" }],
      [],
    ]);
    const turn = await coach.start("s1", { examDate: PLAN.examDate, minutesPerDay: 60, daysOff: [0] });
    expect(turn.status).toBe("waiting");
    expect(turn.message).toBe("The real plan.");
    expect(turn.draft).not.toBeNull();
  });

  it("topics the coach leaves out keep their syllabus place, so none is lost", async () => {
    const coach = coachWith([
      [{ name: "make_plan", args: { ...PLAN, order: ["d", "zzz"] }, id: "1" }],
      [{ name: "save_plan", args: { summary: "ok" }, id: "2" }],
    ]);
    const turn = await coach.start("s1", { examDate: PLAN.examDate, minutesPerDay: 60, daysOff: [0] });
    expect(turn.draft!.input.topics.map((t) => t.id)).toEqual(["d", "a", "b", "c"]);
  });

  it("a bad date comes back to the coach as a message, not a crash", async () => {
    const coach = coachWith([[{ name: "make_plan", args: { ...PLAN, examDate: "2026-12-01" }, id: "1" }], []]);
    const turn = await coach.start("s1", { examDate: "2026-12-01", minutesPerDay: 60, daysOff: [] });
    expect(turn.status).toBe("ended");
    expect(turn.draft).toBeNull();
  });

  it("a coach that keeps calling tools is stopped after COACH_MODEL_CALLS model calls", async () => {
    const loop = Array.from({ length: 20 }, (_, i) => [{ name: "read_progress", args: {}, id: `r${i}` }]);
    const turn = await coachWith(loop).start("s1", { examDate: PLAN.examDate, minutesPerDay: 60, daysOff: [] });
    expect(turn.status).toBe("ended");
    expect(turn.usage.modelCalls).toBe(COACH_MODEL_CALLS);
    expect(turn.message).toBe("The coach stopped before it finished a plan. Please try again.");
  });

  it("stops for the day once the daily limit is spent", async () => {
    await store.addSpend(TODAY, 1000, 100, 0.1);
    const coach = coachWith([[]], 0.1);
    await expect(coach.start("s1", { examDate: PLAN.examDate, minutesPerDay: 60, daysOff: [] })).rejects.toBeInstanceOf(CoachLimitError);
    expect(await store.spent("2026-12-22")).toBe(0);
  });
});
