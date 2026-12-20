import { CHECKS_TO_PASS } from "@study-tree/contracts";
import type { Db } from "./db.ts";
import type { PlanTopic, StudyPlan } from "./study-plan.ts";

/**
 * R6 (20 Dec 2026): what the exam coach reads and writes. Progress per topic with the reasons it is weak, the
 * approved plan per subject, and the coach's spend per day (for its daily limit).
 */

export interface TopicProgress extends PlanTopic {
  unit: string | null;
  checksRight: number;
  /** Why the topic needs more work; empty if nothing says so. */
  weakBecause: string[];
}

export interface SavedPlan {
  subjectId: string;
  examDate: string;
  minutesPerDay: number;
  daysOff: number[];
  plan: StudyPlan;
  summary: string;
  model: string | null;
  approvedAt: string;
}

const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export class CoachStore {
  constructor(private readonly db: Db) {}

  /** "Plan my study" is off until the student turns it on. */
  async on(): Promise<boolean> {
    const res = await this.db.query<{ value: string }>("SELECT value FROM settings WHERE key = 'coach'");
    return res.rows[0]?.value === "on";
  }

  async setOn(on: boolean): Promise<void> {
    await this.db.query("INSERT INTO settings (key, value) VALUES ('coach', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [on ? "on" : "off"]);
  }

  async subjectExists(subjectId: string): Promise<boolean> {
    return (await this.subjectName(subjectId)) !== null;
  }

  async subjectName(subjectId: string): Promise<string | null> {
    return (await this.db.query<{ name: string }>("SELECT name FROM subjects WHERE id = $1", [subjectId])).rows[0]?.name ?? null;
  }

  /** The subject's topics in syllabus order, with status, learned date and why each is weak. */
  async progress(subjectId: string): Promise<TopicProgress[]> {
    const topics = await this.db.query<{ id: string; title: string; unit: string | null; status: PlanTopic["status"]; checks_right: number; taught_at: Date | null }>(
      "SELECT id, title, unit, status, checks_right, taught_at FROM syllabus_topics WHERE subject_id = $1 ORDER BY position",
      [subjectId],
    );
    // Red points in Check my answer, in the topic's chats.
    const red = await this.db.query<{ topic_id: string; n: number }>(
      `SELECT c.topic_id, count(*)::int AS n
         FROM messages m JOIN threads t ON t.id = m.thread_id JOIN conversations c ON c.id = t.conversation_id,
              jsonb_array_elements(coalesce(m.context_info->'myAnswer'->'claims', '[]'::jsonb)) cl
        WHERE c.subject_id = $1 AND c.topic_id IS NOT NULL AND cl->>'verdict' = 'contradicts'
        GROUP BY c.topic_id`,
      [subjectId],
    );
    // The student's red links in Connect the ideas.
    const links = await this.db.query<{ topic_id: string; n: number }>(
      `SELECT l.topic_id, count(*)::int AS n FROM map_links l JOIN syllabus_topics s ON s.id = l.topic_id
        WHERE s.subject_id = $1 AND l.made_by = 'you' AND l.verdict = 'contradicts' GROUP BY l.topic_id`,
      [subjectId],
    );
    const redBy = new Map(red.rows.map((r) => [r.topic_id, r.n]));
    const linkBy = new Map(links.rows.map((r) => [r.topic_id, r.n]));
    return topics.rows.map((t) => {
      const weakBecause: string[] = [];
      const r = redBy.get(t.id) ?? 0;
      const l = linkBy.get(t.id) ?? 0;
      if (r) weakBecause.push(`${r} point${r > 1 ? "s" : ""} in Check my answer contradicted the book`);
      if (l) weakBecause.push(`${l} link${l > 1 ? "s" : ""} in Connect the ideas contradicted the book`);
      if (t.status === "taught" && t.checks_right < CHECKS_TO_PASS) weakBecause.push("taught but not yet checked");
      return {
        id: t.id,
        title: t.title,
        unit: t.unit,
        status: t.status,
        checksRight: t.checks_right,
        weakBecause,
        weak: weakBecause.length > 0,
        ...(t.taught_at ? { learnedOn: localDay(t.taught_at) } : {}),
      };
    });
  }

  async savePlan(p: Omit<SavedPlan, "approvedAt">): Promise<SavedPlan> {
    const res = await this.db.query<{ approved_at: Date }>(
      `INSERT INTO study_plans (subject_id, exam_date, minutes_per_day, days_off, plan, summary, model)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (subject_id) DO UPDATE SET exam_date = $2, minutes_per_day = $3, days_off = $4, plan = $5, summary = $6, model = $7, approved_at = now()
       RETURNING approved_at`,
      [p.subjectId, p.examDate, p.minutesPerDay, JSON.stringify(p.daysOff), JSON.stringify(p.plan), p.summary, p.model],
    );
    return { ...p, approvedAt: res.rows[0]!.approved_at.toISOString() };
  }

  async plan(subjectId: string): Promise<SavedPlan | null> {
    const res = await this.db.query<{ exam_date: string; minutes_per_day: number; days_off: number[]; plan: StudyPlan; summary: string; model: string | null; approved_at: Date }>(
      "SELECT * FROM study_plans WHERE subject_id = $1",
      [subjectId],
    );
    const r = res.rows[0];
    return r ? { subjectId, examDate: r.exam_date, minutesPerDay: r.minutes_per_day, daysOff: r.days_off, plan: r.plan, summary: r.summary, model: r.model, approvedAt: r.approved_at.toISOString() } : null;
  }

  /** Dollars the coach has spent on a day (YYYY-MM-DD). */
  async spent(day: string): Promise<number> {
    const res = await this.db.query<{ usd: number }>("SELECT usd FROM coach_usage WHERE day = $1", [day]);
    return res.rows[0]?.usd ?? 0;
  }

  async addSpend(day: string, inputTokens: number, outputTokens: number, usd: number): Promise<void> {
    await this.db.query(
      `INSERT INTO coach_usage (day, input_tokens, output_tokens, usd) VALUES ($1, $2, $3, $4)
       ON CONFLICT (day) DO UPDATE SET input_tokens = coach_usage.input_tokens + $2, output_tokens = coach_usage.output_tokens + $3, usd = coach_usage.usd + $4`,
      [day, inputTokens, outputTokens, usd],
    );
  }
}

export { localDay };
