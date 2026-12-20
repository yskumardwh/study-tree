import { describe, expect, it } from "vitest";
import { addDays, checkPlan, makePlan, type PlanInput, type PlanTopic } from "./study-plan.ts";

/** R6 step 1 (20 Dec 2026): the plan maker against the student situations the coach's eval will use. */

const topics = (n: number, status: PlanTopic["status"] = "not_started", from = 1): PlanTopic[] =>
  Array.from({ length: n }, (_, i) => ({ id: `t${from + i}`, title: `Topic ${from + i}`, status }));
const plan = (input: PlanInput) => {
  const p = makePlan(input);
  expect(checkPlan(input, p)).toEqual([]);
  return p;
};
const newOn = (p: ReturnType<typeof makePlan>, date: string) => p.days.find((d) => d.date === date)!.items.filter((x) => x.kind === "new").map((x) => x.topicId);
const reviseDates = (p: ReturnType<typeof makePlan>, id: string) => p.days.filter((d) => d.items.some((x) => x.kind === "revise" && x.topicId === id)).map((d) => d.date);

// Mon 21 Dec 2026 is a Monday.
const MON = "2026-12-21";

describe("study plan", () => {
  it("exam in 7 days, 6 topics, an hour a day: all learned, revised on spaced days, one buffer day", () => {
    const p = plan({ today: MON, examDate: addDays(MON, 7), minutesPerDay: 60, topics: topics(6) });
    expect(p.days.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(MON, i)));
    expect(p.dropped).toEqual([]);
    expect(p.bufferFrom).toBe(addDays(MON, 6));
    expect(newOn(p, MON)).toEqual(["t1"]);
    // Topic 1, learned Monday: revised 1 and 3 days later (7 is after the exam).
    expect(reviseDates(p, "t1")).toEqual([addDays(MON, 1), addDays(MON, 3)]);
    expect(p.days.at(-1)!.items.at(-1)!.kind).toBe("buffer");
  });

  it("3 weak topics already learned: revised on the first two days, then 3 and 7 days later", () => {
    const t = [...topics(3, "taught").map((x) => ({ ...x, weak: true })), ...topics(4, "not_started", 4)];
    const p = plan({ today: MON, examDate: addDays(MON, 14), minutesPerDay: 60, topics: t });
    for (const id of ["t1", "t2", "t3"]) expect(reviseDates(p, id).length).toBe(3);
    expect(reviseDates(p, "t1")[0]).toBe(MON);
    expect(reviseDates(p, "t2")[0]).toBe(addDays(MON, 1));
  });

  it("missed 2 days: replanning from the new today keeps every topic, in a shorter time", () => {
    const first = plan({ today: MON, examDate: addDays(MON, 20), minutesPerDay: 60, topics: topics(10) });
    expect(first.dropped).toEqual([]);
    // Two days later, nothing done: the same topics, two fewer days.
    const again = plan({ today: addDays(MON, 2), examDate: addDays(MON, 20), minutesPerDay: 60, topics: topics(10) });
    expect(again.days[0]!.date).toBe(addDays(MON, 2));
    expect(again.dropped).toEqual([]);
  });

  it("40 topics in 20 days at an hour a day: what fits is planned, the rest dropped from the end and listed", () => {
    const input = { today: MON, examDate: addDays(MON, 20), minutesPerDay: 60, topics: topics(40) };
    const p = plan(input);
    expect(p.dropped.length).toBeGreaterThan(0);
    expect(p.dropped.at(-1)!.id).toBe("t40");
    expect(p.notes[0]).toMatch(/new topics? did not fit/);
  });

  it("only weekends free: nothing on weekdays", () => {
    const p = plan({ today: MON, examDate: addDays(MON, 28), minutesPerDay: 120, daysOff: [1, 2, 3, 4, 5], topics: topics(8) });
    expect(p.days.every((d) => [0, 6].includes(new Date(`${d.date}T00:00:00Z`).getUTCDay()))).toBe(true);
    expect(p.days).toHaveLength(8);
  });

  it("everything learned already: only revision and the buffer", () => {
    const p = plan({ today: MON, examDate: addDays(MON, 14), minutesPerDay: 45, topics: [...topics(5, "checked"), { id: "w", title: "Weak one", status: "revised", weak: true }] });
    expect(p.days.flatMap((d) => d.items).some((x) => x.kind === "new")).toBe(false);
    for (const id of ["t1", "t2", "t3", "t4", "t5"]) expect(reviseDates(p, id).length).toBe(1);
    expect(reviseDates(p, "w").length).toBe(3);
  });

  it("exam tomorrow: one day, no buffer, a short plan", () => {
    const p = plan({ today: MON, examDate: addDays(MON, 1), minutesPerDay: 60, topics: [...topics(1, "taught").map((x) => ({ ...x, weak: true })), ...topics(3, "not_started", 2)] });
    expect(p.days).toHaveLength(1);
    expect(p.bufferFrom).toBeNull();
    expect(p.days[0]!.items[0]).toMatchObject({ kind: "revise", topicId: "t1" });
  });

  it("30 minutes a day: a new topic takes the whole day", () => {
    const p = plan({ today: MON, examDate: addDays(MON, 10), minutesPerDay: 30, topics: topics(4) });
    for (const d of p.days) expect(d.minutes).toBeLessThanOrEqual(30);
  });

  it("refuses an exam today or in the past, and a week with no study days", () => {
    expect(() => makePlan({ today: MON, examDate: MON, minutesPerDay: 60, topics: [] })).toThrow("after today");
    expect(() => makePlan({ today: MON, examDate: addDays(MON, 9), minutesPerDay: 60, daysOff: [0, 1, 2, 3, 4, 5, 6], topics: [] })).toThrow("day off");
    expect(() => makePlan({ today: "21/12/2026", examDate: addDays(MON, 9), minutesPerDay: 60, topics: [] })).toThrow("Not a date");
  });

  it("a topic learned 2 days ago keeps its spacing: revised 3, 7 and 14 days after it was learned", () => {
    const p = plan({ today: MON, examDate: addDays(MON, 20), minutesPerDay: 60, topics: [{ id: "x", title: "Learned", status: "checked", learnedOn: addDays(MON, -2) }, ...topics(3)] });
    expect(reviseDates(p, "x")).toEqual([addDays(MON, 1), addDays(MON, 5), addDays(MON, 12)]);
  });

  it("a busy fortnight with carried-over revision never revises a topic twice in a day", () => {
    const t = [{ id: "w1", title: "Blood cells", status: "taught" as const, weak: true }, { id: "w2", title: "Heart anatomy", status: "checked" as const, weak: true }, ...topics(8)];
    plan({ today: MON, examDate: addDays(MON, 14), minutesPerDay: 60, daysOff: [0], topics: t });
    plan({ today: MON, examDate: addDays(MON, 10), minutesPerDay: 50, topics: topics(9) });
  });

  it("the checker catches a broken plan", () => {
    const input = { today: MON, examDate: addDays(MON, 7), minutesPerDay: 60, topics: topics(2) };
    const p = makePlan(input);
    p.days[0]!.items.push({ kind: "new", topicId: "t9", title: "Extra", minutes: 50 });
    p.days.push({ date: addDays(MON, 7), items: [{ kind: "revise", topicId: "t1", title: "Topic 1", minutes: 10, round: 1 }, { kind: "revise", topicId: "t1", title: "Topic 1", minutes: 10, round: 2 }], minutes: 20 });
    const wrong = checkPlan(input, p);
    expect(wrong.some((w) => w.includes("more than 60"))).toBe(true);
    expect(wrong.some((w) => w.includes("outside today"))).toBe(true);
    expect(wrong.some((w) => w.includes("revises a topic twice"))).toBe(true);
  });
});
