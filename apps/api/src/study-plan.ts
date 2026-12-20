/**
 * R6 step 1 (20 Dec 2026): the plan maker. Plain code, no model: it lays topics and revision onto days. The coach
 * (step 2) decides what matters, by the ORDER it passes topics in (weak first, what to drop if time is short), and
 * explains the plan; counting days is left to code, where it can't go wrong.
 * Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md.
 *
 * The rules, also checked by checkPlan (used by the eval):
 *   - study days run from today to the day before the exam, skipping days off
 *   - the last study days are a buffer (past papers, weakest topics): 3 days if 14 or more study days, else 1 if 7
 *     or more, else none
 *   - each day: revision due that day first, then new topics, never more than the day's minutes; while new topics
 *     are left, a learning day keeps room for one, and extra revision moves to the next day
 *   - one revision of a topic a day at most
 *   - a new topic is revised 1, 3, 7 and 14 days after it is learned (on the next study day if that is a day off),
 *     while there are study days left
 *   - topics already learned get revision too: weak ones on the first days (and again 3 and 7 days later); the rest on
 *     their remaining spaced days if the learned date is known and one is still ahead, otherwise once, spread out
 *   - new topics that don't fit before the buffer are dropped, last ones first, and listed
 */

export type TopicStatus = "not_started" | "taught" | "checked" | "revised";

export interface PlanTopic {
  id: string;
  title: string;
  status: TopicStatus;
  /** Wrong answers, red claims or red map links: revise early and often. */
  weak?: boolean;
  /** YYYY-MM-DD, when it was first learned (if known): its revision keeps the 1, 3, 7, 14-day spacing. */
  learnedOn?: string;
}

export interface PlanInput {
  /** YYYY-MM-DD, the student's today. */
  today: string;
  /** YYYY-MM-DD, the exam day (nothing is planned on it). */
  examDate: string;
  minutesPerDay: number;
  /** Weekdays with no study: 0 Sunday … 6 Saturday. */
  daysOff?: number[];
  /** In the order to learn them: the coach puts what matters first. */
  topics: PlanTopic[];
  /** Minutes for a new topic (lesson and check) and for one revision of a topic. */
  newMinutes?: number;
  reviseMinutes?: number;
}

export type PlanItem =
  | { kind: "new"; topicId: string; title: string; minutes: number }
  | { kind: "revise"; topicId: string; title: string; minutes: number; round: number }
  | { kind: "buffer"; minutes: number; topicIds: string[] };

export interface PlanDay {
  date: string;
  items: PlanItem[];
  minutes: number;
}

export interface StudyPlan {
  days: PlanDay[];
  /** New topics with no room before the buffer, in the order they were given. */
  dropped: { id: string; title: string }[];
  bufferFrom: string | null;
  notes: string[];
}

export const NEW_MINUTES = 40;
export const REVISE_MINUTES = 10;
export const SPACING = [1, 3, 7, 14];

const DAY = 86_400_000;
const parse = (d: string): number => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`Not a date: ${d}`);
  return Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
};
export const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number): string => isoDay(parse(d) + n * DAY);
const weekday = (d: string): number => new Date(parse(d)).getUTCDay();

export const bufferDaysFor = (studyDays: number): number => (studyDays >= 14 ? 3 : studyDays >= 7 ? 1 : 0);

export function makePlan(input: PlanInput): StudyPlan {
  const start = parse(input.today);
  const exam = parse(input.examDate);
  if (exam <= start) throw new Error("The exam date must be after today.");
  if (!(input.minutesPerDay >= 10)) throw new Error("Plan at least 10 minutes a day.");
  const off = new Set(input.daysOff ?? []);
  if (off.size >= 7) throw new Error("Every day of the week is a day off.");
  const newMin = Math.min(input.newMinutes ?? NEW_MINUTES, input.minutesPerDay);
  const revMin = Math.min(input.reviseMinutes ?? REVISE_MINUTES, input.minutesPerDay);

  const dates: string[] = [];
  for (let t = start; t < exam; t += DAY) if (!off.has(weekday(isoDay(t)))) dates.push(isoDay(t));
  const notes: string[] = [];
  if (dates.length === 0) return { days: [], dropped: input.topics.filter((t) => t.status === "not_started").map(({ id, title }) => ({ id, title })), bufferFrom: null, notes: ["No study days before the exam."] };

  const buffer = bufferDaysFor(dates.length);
  const learnDays = dates.slice(0, dates.length - buffer);
  const days: PlanDay[] = dates.map((date) => ({ date, items: [], minutes: 0 }));
  const indexOf = new Map(dates.map((d, i) => [d, i]));
  /** The first study day on or after a date, or -1 if none is left. */
  const onOrAfter = (d: string): number => {
    for (let t = parse(d); t < exam; t += DAY) {
      const i = indexOf.get(isoDay(t));
      if (i !== undefined) return i;
    }
    return -1;
  };

  // Revision waiting for a day: [day index, topic, round]. A full day passes its revision to the next study day.
  const due: { day: number; topic: PlanTopic; round: number }[] = [];
  const learned = input.topics.filter((t) => t.status !== "not_started");
  const weak = learned.filter((t) => t.weak);
  const strong = learned.filter((t) => !t.weak);
  // Weak topics take turns on the first two study days, then come back 3 and 7 days later.
  weak.forEach((t, i) => {
    const first = Math.min(i % Math.max(1, Math.min(2, learnDays.length)), dates.length - 1);
    for (const [round, gap] of [0, 3, 7].entries()) {
      const d = onOrAfter(addDays(dates[first]!, gap));
      if (d >= 0) due.push({ day: d, topic: t, round: round + 1 });
    }
  });
  // Strong topics: their spaced days still ahead, if the learned date is known; else once, spread over the learning
  // days (the buffer is for the weakest).
  const spaced = (t: PlanTopic) => (t.learnedOn ? SPACING.map((gap, r) => ({ date: addDays(t.learnedOn!, gap), round: r + 1 })).filter((x) => x.date >= input.today) : []);
  const unspaced = strong.filter((t) => spaced(t).length === 0);
  for (const t of strong) for (const x of spaced(t)) {
    const d = onOrAfter(x.date);
    if (d >= 0) due.push({ day: d, topic: t, round: x.round });
  }
  const spread = Math.max(1, learnDays.length);
  unspaced.forEach((t, i) => due.push({ day: Math.min(Math.floor(((i + 0.5) * spread) / Math.max(1, unspaced.length)), dates.length - 1), topic: t, round: 1 }));

  const fresh = input.topics.filter((t) => t.status === "not_started");
  let next = 0;
  for (let i = 0; i < dates.length; i++) {
    const day = days[i]!;
    // Revision due today (or carried over), weak first.
    const today = due.filter((x) => x.day <= i).sort((a, b) => Number(!!b.topic.weak) - Number(!!a.topic.weak) || a.day - b.day);
    // On a learning day with new topics left, room for one new topic is kept: more revision moves to the next day.
    const room = i < learnDays.length && next < fresh.length ? input.minutesPerDay - newMin : input.minutesPerDay;
    const revisedToday = new Set<string>();
    for (const x of today.sort((a, b) => a.round - b.round)) {
      // One revision of a topic a day: a later round waits for the next study day.
      if (revisedToday.has(x.topic.id) || day.minutes + revMin > Math.max(room, revMin)) {
        x.day = i + 1;
        continue;
      }
      day.items.push({ kind: "revise", topicId: x.topic.id, title: x.topic.title, minutes: revMin, round: x.round });
      revisedToday.add(x.topic.id);
      day.minutes += revMin;
      due.splice(due.indexOf(x), 1);
    }
    if (i < learnDays.length) {
      // New topics while they fit in the day.
      while (next < fresh.length && (day.minutes + newMin <= input.minutesPerDay)) {
        const t = fresh[next++]!;
        day.items.push({ kind: "new", topicId: t.id, title: t.title, minutes: newMin });
        day.minutes += newMin;
        for (const [round, gap] of SPACING.entries()) {
          const d = onOrAfter(addDays(day.date, gap));
          if (d >= 0) due.push({ day: d, topic: t, round: round + 1 });
        }
      }
    } else {
      // Buffer: past papers and the weakest topics, with the time left.
      const left = input.minutesPerDay - day.minutes;
      if (left > 0) {
        day.items.push({ kind: "buffer", minutes: left, topicIds: [...weak, ...fresh.slice(0, next).filter((t) => t.weak)].map((t) => t.id) });
        day.minutes += left;
      }
    }
  }
  const dropped = fresh.slice(next).map(({ id, title }) => ({ id, title }));
  const lost = due.length;
  if (dropped.length) notes.push(`${dropped.length} new topic${dropped.length > 1 ? "s" : ""} did not fit before the exam.`);
  if (lost) notes.push(`${lost} revision${lost > 1 ? "s" : ""} did not fit before the exam.`);
  return { days, dropped, bufferFrom: buffer ? dates[dates.length - buffer]! : null, notes };
}

/** The fewest minutes a day (in steps of 10, up to 10 hours) that fit every new topic; null if none does. */
export function minutesToFitAll(input: PlanInput): number | null {
  for (let m = Math.max(10, Math.ceil(input.minutesPerDay / 10) * 10); m <= 600; m += 10) {
    if (makePlan({ ...input, minutesPerDay: m }).dropped.length === 0) return m;
  }
  return null;
}

/** The plan's rules, checked from the outside (the eval's free grader). Returns what is wrong; empty if nothing. */
export function checkPlan(input: PlanInput, plan: StudyPlan): string[] {
  const wrong: string[] = [];
  const off = new Set(input.daysOff ?? []);
  const learnedOn = new Map<string, string>();
  for (const d of plan.days) {
    if (d.date < input.today || d.date >= input.examDate) wrong.push(`${d.date} is outside today to the day before the exam`);
    if (off.has(weekday(d.date)) && d.items.length) wrong.push(`${d.date} is a day off`);
    const total = d.items.reduce((n, x) => n + x.minutes, 0);
    if (total > input.minutesPerDay) wrong.push(`${d.date} has ${total} minutes, more than ${input.minutesPerDay}`);
    const revised = d.items.filter((x) => x.kind === "revise").map((x) => x.topicId);
    if (new Set(revised).size < revised.length) wrong.push(`${d.date} revises a topic twice`);
    for (const x of d.items) {
      if (x.kind === "new") {
        if (learnedOn.has(x.topicId)) wrong.push(`${x.title} is learned twice`);
        learnedOn.set(x.topicId, d.date);
        if (plan.bufferFrom && d.date >= plan.bufferFrom) wrong.push(`${x.title} is learned in the buffer`);
      }
      if (x.kind === "revise" && input.topics.find((t) => t.id === x.topicId)?.status === "not_started") {
        const on = learnedOn.get(x.topicId);
        if (!on || on >= d.date) wrong.push(`${x.title} is revised before it is learned`);
      }
    }
  }
  const fresh = input.topics.filter((t) => t.status === "not_started");
  for (const t of fresh) {
    const placed = learnedOn.has(t.id);
    const dropped = plan.dropped.some((x) => x.id === t.id);
    if (placed === dropped) wrong.push(`${t.title} is ${placed ? "both planned and dropped" : "neither planned nor dropped"}`);
  }
  // Dropped topics are the last ones given: a later topic is never planned while an earlier one is dropped.
  const firstDropped = fresh.findIndex((t) => plan.dropped.some((x) => x.id === t.id));
  if (firstDropped >= 0 && fresh.slice(firstDropped).some((t) => learnedOn.has(t.id))) wrong.push("a topic was planned after an earlier one was dropped");
  // Weak learned topics are revised in the first two study days.
  const firstTwo = new Set(plan.days.slice(0, 2).flatMap((d) => d.items.filter((x) => x.kind === "revise").map((x) => x.topicId)));
  for (const t of input.topics.filter((t) => t.weak && t.status !== "not_started")) if (plan.days.length >= 2 && !firstTwo.has(t.id) && input.minutesPerDay >= 2 * (input.reviseMinutes ?? REVISE_MINUTES)) wrong.push(`weak topic ${t.title} is not revised in the first two days`);
  return wrong;
}
