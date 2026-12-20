import type { FastifyInstance } from "fastify";
import { GoogleSentResponse, GoogleStatus, ToCalendarResponse, ToDriveResponse } from "@study-tree/contracts";
import type { Db } from "./db.ts";
import { topicAsMarkdown } from "./export.ts";
import { GoogleError, notesToDrive, planToCalendar, type GoogleAuth, type GoogleConnect } from "./google.ts";
import type { Library } from "./library.ts";
import type { Store } from "./store.ts";

/**
 * R6 step 7 (20 Dec 2026): connecting Google (sign in, sign out), the plan into Google Calendar, a topic's notes into
 * Google Drive. Every write is the student's click on a button that says what will be written.
 * Setup: docs/google.md.
 */

export interface GoogleDeps {
  auth: GoogleAuth;
  connect: GoogleConnect;
}

const NOT_SET_UP = "Google is not set up. See docs/google.md.";

export function googleRoutes(app: FastifyInstance, deps: { db: Db; library: Library; store: Store; google: GoogleDeps | null }): void {
  const { db, library, google } = deps;

  const failed = (err: unknown, reply: { code(n: number): { send(b: unknown): unknown } }) => {
    if (err instanceof GoogleError) return reply.code(502).send({ error: err.message });
    app.log.error(err);
    return reply.code(502).send({ error: "Google could not be reached. Check the internet connection, then try again." });
  };

  app.get("/api/google", async () =>
    GoogleStatus.parse(google ? { configured: true, ...(({ connected, connectedAt }) => ({ connected, connectedAt }))(google.auth.status()) } : { configured: false, connected: false, connectedAt: null }));

  app.get("/api/google/connect", async (_req, reply) => {
    if (!google) return reply.code(409).send({ error: NOT_SET_UP });
    return reply.redirect(google.auth.consentUrl());
  });

  /** Google sends the browser back here after the consent screen; then back to the app. */
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/google/callback", async (req, reply) => {
    if (!google) return reply.code(409).send({ error: NOT_SET_UP });
    const back = new URL(google.auth.config.returnUrl);
    try {
      if (req.query.error || !req.query.code || !req.query.state) throw new GoogleError(req.query.error === "access_denied" ? "You did not allow study tree in Google." : "Google did not finish the sign-in.");
      await google.auth.finish(req.query.code, req.query.state);
      back.searchParams.set("google", "connected");
    } catch (err) {
      back.searchParams.set("google", "failed");
      back.searchParams.set("reason", err instanceof GoogleError ? err.message : "Google could not be reached.");
      if (!(err instanceof GoogleError)) app.log.error(err);
    }
    return reply.redirect(back.toString());
  });

  app.post("/api/google/disconnect", async (_req, reply) => {
    if (!google) return reply.code(409).send({ error: NOT_SET_UP });
    await google.auth.disconnect();
    return GoogleStatus.parse({ configured: true, connected: false, connectedAt: null });
  });

  app.get<{ Params: { id: string } }>("/api/subjects/:id/google", async (req) => {
    const plan = await db.query<{ detail: { events: { link: string | null }[]; approvedAt: string }; at: Date }>("SELECT detail, at FROM google_sent WHERE kind = 'plan' AND ref = $1", [req.params.id]);
    const notes = await db.query<{ ref: string; detail: { link: string | null }; at: Date }>(
      "SELECT g.ref, g.detail, g.at FROM google_sent g JOIN syllabus_topics t ON t.id = g.ref WHERE g.kind = 'notes' AND t.subject_id = $1",
      [req.params.id],
    );
    const p = plan.rows[0];
    return GoogleSentResponse.parse({
      plan: p ? { at: p.at.toISOString(), events: p.detail.events.length, approvedAt: p.detail.approvedAt, link: p.detail.events[0]?.link ?? null } : null,
      notes: notes.rows.map((n) => ({ topicId: n.ref, at: n.at.toISOString(), link: n.detail.link })),
    });
  });

  app.post<{ Params: { id: string } }>("/api/subjects/:id/plan/to-calendar", async (req, reply) => {
    if (!google) return reply.code(409).send({ error: NOT_SET_UP });
    const saved = await library.coach.plan(req.params.id);
    const name = await library.coach.subjectName(req.params.id);
    if (!saved || !name) return reply.code(404).send({ error: "This subject has no saved plan." });
    try {
      const r = await planToCalendar(google.connect, { subjectName: name, examDate: saved.examDate, plan: saved.plan });
      const of = saved.plan.days.filter((d) => d.items.length).length + 1;
      if (r.sent.length) {
        await db.query(
          `INSERT INTO google_sent (kind, ref, detail) VALUES ('plan', $1, $2) ON CONFLICT (kind, ref) DO UPDATE SET detail = $2, at = now()`,
          [req.params.id, JSON.stringify({ events: r.sent, approvedAt: saved.approvedAt })],
        );
      }
      return ToCalendarResponse.parse({ added: r.sent.length, of, error: r.error, link: r.sent[0]?.link ?? null });
    } catch (err) {
      return failed(err, reply);
    }
  });

  app.post<{ Params: { id: string } }>("/api/topics/:id/notes/to-drive", async (req, reply) => {
    if (!google) return reply.code(409).send({ error: NOT_SET_UP });
    const topic = await library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    try {
      const file = await topicAsMarkdown(deps.store, { id: topic.id, title: topic.title, subjectName: topic.subjectName }, await library.maps.get(topic.id, topic.title));
      const made = await notesToDrive(google.connect, { title: `Study tree - ${topic.subjectName} - ${topic.title}`, markdown: file.text });
      await db.query(
        `INSERT INTO google_sent (kind, ref, detail) VALUES ('notes', $1, $2) ON CONFLICT (kind, ref) DO UPDATE SET detail = $2, at = now()`,
        [topic.id, JSON.stringify(made)],
      );
      return ToDriveResponse.parse({ link: made.link, as: made.as });
    } catch (err) {
      return failed(err, reply);
    }
  });
}
