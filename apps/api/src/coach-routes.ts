import type { FastifyInstance } from "fastify";
import { CardMaterialResponse, CoachSetting, CoachTurnOut, PlanAnswerBody, PlanBody, SavedPlanResponse, TopicProgressResponse } from "@study-tree/contracts";
import { Coach, COACH_PRICES, coachModel, CoachLimitError, CoachRunGone, fakeCoachModel, type CoachTurn } from "./coach.ts";
import { localDay } from "./coach-store.ts";
import type { Library } from "./library.ts";
import type { ChatProvider } from "./provider.ts";
import { minutesToFitAll } from "./study-plan.ts";
import { planAsIcs } from "./ics.ts";
import { topicAsMarkdown } from "./export.ts";
import type { Store } from "./store.ts";

/**
 * R6 step 4 (20 Dec 2026): "Plan my study". The setting (off until turned on); a subject's saved plan, with the
 * planned topics the student has missed; a new plan from the coach, waiting for approval; the student's answer.
 * With PROVIDER=fake the coach is scripted (no Claude). Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md.
 */

const OFF = "Plan my study is off. Turn it on in My books.";
/** Pages sent for card making: enough for a topic's core, small enough for a chat. */
export const CARD_PAGES = 4;
const firstError = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "That request is not right.";

/** A download: the file name in both forms (plain, and UTF-8 for names in other scripts). */
const attachment = (name: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export function coachRoutes(app: FastifyInstance, deps: { library: Library; provider: ChatProvider; store: Store; today?: () => string }): void {
  const store = deps.library.coach;
  const fake = deps.provider.name === "fake";
  const modelName = fake ? "fake" : "claude-haiku-5-5";
  const today = deps.today ?? (() => localDay(new Date()));
  const coach = new Coach({
    store,
    model: fake ? fakeCoachModel : () => coachModel(modelName),
    modelName,
    prices: COACH_PRICES[modelName] ?? [0, 0],
    today,
  });

  const turnOut = (t: CoachTurn) =>
    CoachTurnOut.parse({
      runId: t.runId,
      status: t.status,
      plan: t.draft?.plan ?? null,
      examDate: t.draft?.input.examDate ?? null,
      minutesPerDay: t.draft?.input.minutesPerDay ?? null,
      minutesToFitAll: t.draft && t.draft.plan.dropped.length ? minutesToFitAll(t.draft.input) : null,
      message: t.message,
      usage: t.usage,
    });

  /** Coach errors the student can act on; anything else is logged and said plainly. */
  const failed = (err: unknown, reply: { code(n: number): { send(b: unknown): unknown } }) => {
    if (err instanceof CoachLimitError) return reply.code(429).send({ error: err.message });
    if (err instanceof CoachRunGone) return reply.code(410).send({ error: err.message });
    app.log.error(err);
    return reply.code(502).send({ error: "The coach could not finish. Please try again." });
  };

  app.get("/api/coach", async () => CoachSetting.parse({ on: await store.on() }));
  app.put("/api/coach", async (req, reply) => {
    const parsed = CoachSetting.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Say whether Plan my study is on." });
    await store.setOn(parsed.data.on);
    return CoachSetting.parse({ on: await store.on() });
  });

  app.get<{ Params: { id: string } }>("/api/subjects/:id/plan", async (req, reply) => {
    if (!(await store.subjectExists(req.params.id))) return reply.code(404).send({ error: "This subject is not there any more." });
    const saved = await store.plan(req.params.id);
    const now = today();
    if (!saved) return SavedPlanResponse.parse({ plan: null, today: now });
    const notStarted = new Set((await store.progress(req.params.id)).filter((t) => t.status === "not_started").map((t) => t.id));
    const missed = saved.plan.days
      .filter((d) => d.date < now)
      .flatMap((d) => d.items.flatMap((x) => (x.kind === "new" && notStarted.has(x.topicId) ? [{ id: x.topicId, title: x.title, date: d.date }] : [])));
    return SavedPlanResponse.parse({
      plan: { examDate: saved.examDate, minutesPerDay: saved.minutesPerDay, daysOff: saved.daysOff, plan: saved.plan, summary: saved.summary, approvedAt: saved.approvedAt, missed },
      today: now,
    });
  });

  /** Step 6 (read by the MCP server): a subject's topics with progress and why each is weak. */
  app.get<{ Params: { id: string } }>("/api/subjects/:id/progress", async (req, reply) => {
    if (!(await store.subjectExists(req.params.id))) return reply.code(404).send({ error: "This subject is not there any more." });
    const topics = await store.progress(req.params.id);
    return TopicProgressResponse.parse({ topics: topics.map((t) => ({ id: t.id, title: t.title, unit: t.unit, status: t.status, learnedOn: t.learnedOn ?? null, weakBecause: t.weakBecause })) });
  });

  /** Step 6 (read by the MCP server): a topic's revision cards and its first pages, to make cards from the book. */
  app.get<{ Params: { id: string } }>("/api/topics/:id/card-material", async (req, reply) => {
    const topic = await deps.library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    const map = await deps.library.maps.get(topic.id, topic.title);
    const pages = await deps.library.topicPages(topic.id, CARD_PAGES);
    return CardMaterialResponse.parse({
      topic: topic.title,
      subject: topic.subjectName,
      cards: (map?.links ?? []).filter((l) => l.card).map((l) => ({ question: l.card!.question, answer: l.card!.answer, page: l.page?.label ?? null })),
      pages: pages.map((p) => ({ label: p.label, text: p.text })),
    });
  });

  /** Step 5: the saved plan as a calendar file, one all-day event a day and the exam. */
  app.get<{ Params: { id: string } }>("/api/subjects/:id/plan.ics", async (req, reply) => {
    const saved = await store.plan(req.params.id);
    const name = await store.subjectName(req.params.id);
    if (!saved || !name) return reply.code(404).send({ error: "This subject has no saved plan." });
    return reply
      .header("content-type", "text/calendar; charset=utf-8")
      .header("content-disposition", attachment(`Study plan - ${name}.ics`))
      .send(planAsIcs({ subjectId: req.params.id, subjectName: name, examDate: saved.examDate, plan: saved.plan }));
  });

  /** Step 5: a topic's notes (its chats and revision cards) as one Markdown file. */
  app.get<{ Params: { id: string } }>("/api/topics/:id/notes.md", async (req, reply) => {
    const topic = await deps.library.topicInfo(req.params.id);
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    const file = await topicAsMarkdown(deps.store, { id: topic.id, title: topic.title, subjectName: topic.subjectName }, await deps.library.maps.get(topic.id, topic.title));
    return reply.header("content-type", "text/markdown; charset=utf-8").header("content-disposition", attachment(file.name)).send(file.text);
  });

  app.post<{ Params: { id: string } }>("/api/subjects/:id/plan", async (req, reply) => {
    if (!(await store.on())) return reply.code(409).send({ error: OFF });
    if (!(await store.subjectExists(req.params.id))) return reply.code(404).send({ error: "This subject is not there any more." });
    const parsed = PlanBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: firstError(parsed.error) });
    if (parsed.data.examDate <= today()) return reply.code(400).send({ error: "The exam date must be after today." });
    if ((await store.progress(req.params.id)).length === 0) return reply.code(400).send({ error: "This subject has no syllabus topics yet. Add its syllabus first." });
    try {
      const { note, ...rest } = parsed.data;
      return turnOut(await coach.start(req.params.id, { ...rest, ...(note ? { note } : {}) }));
    } catch (err) {
      return failed(err, reply);
    }
  });

  app.post<{ Params: { runId: string } }>("/api/coach/runs/:runId", async (req, reply) => {
    if (!(await store.on())) return reply.code(409).send({ error: OFF });
    const parsed = PlanAnswerBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: firstError(parsed.error) });
    try {
      return turnOut(await coach.answer(req.params.runId, "approve" in parsed.data ? { approve: true } : { change: parsed.data.change }));
    } catch (err) {
      return failed(err, reply);
    }
  });
}
