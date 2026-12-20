import type { StudyPlan } from "./study-plan.ts";

/**
 * R6 step 5 (20 Dec 2026): a saved plan as a calendar file (.ics, RFC 5545) that any calendar opens: one all-day
 * event a day with that day's study (the founder's answer to Q1), and one on the exam day. All-day dates carry no
 * time zone, so the days don't shift between the student's calendar and the plan. Each event's UID is fixed per
 * subject and day, so importing a new plan replaces the old days in calendars that honour UIDs.
 */

/** Text values: backslash, semicolon, comma and line breaks escaped. */
export const icsText = (s: string): string => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Lines longer than 75 octets are folded: a line break and one space, never splitting a UTF-8 character. */
export function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const ymd = (d: string) => d.replace(/-/g, "");
const nextDay = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
};

export function planAsIcs(p: { subjectId: string; subjectName: string; examDate: string; plan: StudyPlan; now?: Date }): string {
  const stamp = (p.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//study tree//Plan my study//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(`Study plan: ${p.subjectName}`)}`];
  const event = (date: string, uid: string, summary: string, description: string) => {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}@study-tree`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(date)}`,
      `DTEND;VALUE=DATE:${ymd(nextDay(date))}`,
      `SUMMARY:${icsText(summary)}`,
      `DESCRIPTION:${icsText(description)}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  };
  for (const d of p.plan.days) {
    if (!d.items.length) continue;
    const what = d.items.map((x) => (x.kind === "new" ? `Learn: ${x.title} (${x.minutes} min)` : x.kind === "revise" ? `Revise: ${x.title} (${x.minutes} min)` : `Practise: past papers and your weakest topics (${x.minutes} min)`));
    event(d.date, `${p.subjectId}-${d.date}`, `Study ${p.subjectName}: ${d.minutes} min`, what.join("\n"));
  }
  event(p.examDate, `${p.subjectId}-exam`, `Exam: ${p.subjectName}`, "Good luck.");
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
