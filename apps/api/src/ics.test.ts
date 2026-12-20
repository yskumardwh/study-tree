import { describe, expect, it } from "vitest";
import { fold, icsText, planAsIcs } from "./ics.ts";
import type { StudyPlan } from "./study-plan.ts";

/** R6 step 5 (20 Dec 2026): the plan as a calendar file. */

const PLAN: StudyPlan = {
  days: [
    { date: "2026-12-21", minutes: 40, items: [{ kind: "new", topicId: "a", title: "Heart anatomy", minutes: 40 }] },
    { date: "2026-12-22", minutes: 0, items: [] },
    { date: "2026-12-31", minutes: 50, items: [{ kind: "revise", topicId: "a", title: "Heart anatomy", minutes: 10, round: 1 }, { kind: "buffer", minutes: 40, topicIds: [] }] },
  ],
  dropped: [],
  bufferFrom: "2026-12-31",
  notes: [],
};

describe("plan as a calendar file", () => {
  const ics = planAsIcs({ subjectId: "s1", subjectName: "Physiology, part 1", examDate: "2027-01-03", plan: PLAN, now: new Date("2026-12-20T18:00:00.000Z") });
  const events = ics.replace(/\r\n /g, "").split("BEGIN:VEVENT").slice(1); // unfolded

  it("is a calendar with CRLF lines", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("has one all-day event per day with study, none for a free day, and the exam", () => {
    expect(events).toHaveLength(3);
    expect(events[0]).toContain("DTSTART;VALUE=DATE:20261221\r\nDTEND;VALUE=DATE:20261222");
    expect(events[0]).toContain("SUMMARY:Study Physiology\\, part 1: 40 min");
    expect(events[0]).toContain("UID:s1-2026-12-21@study-tree");
    expect(events[0]).toContain("DTSTAMP:20261220T180000Z");
    expect(events[1]).toContain("DESCRIPTION:Revise: Heart anatomy (10 min)\\nPractise: past papers and your weakest topics (40 min)");
    // Over the year's end: the event ends the next day.
    expect(events[1]).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101");
    expect(events[2]).toContain("SUMMARY:Exam: Physiology\\, part 1");
    expect(ics).not.toContain("20261222\r\nDTEND;VALUE=DATE:20261223");
  });

  it("escapes text and folds long lines without breaking a character", () => {
    expect(icsText("a;b,c\\d\ne")).toBe("a\\;b\\,c\\\\d\\ne");
    const long = `SUMMARY:${"హృదయం ".repeat(20)}`;
    const folded = fold(long);
    for (const part of folded.split("\r\n")) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n ").join("")).toBe(long);
  });
});
