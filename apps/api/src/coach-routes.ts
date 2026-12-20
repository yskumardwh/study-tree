import type { FastifyInstance } from "fastify";
import { CoachSetting, CoachTurnOut, PlanAnswerBody, PlanBody, SavedPlanResponse } from "@study-tree/contracts";
import { Coach, COACH_PRICES, coachModel, CoachLimitError, CoachRunGone, fakeCoachModel, type CoachTurn } from "./coach.ts";
import { localDay } from "./coach-store.ts";
import type { Library } from "./library.ts";
import type { ChatProvider } from "./provider.ts";
import { minutesToFitAll } from "./study-plan.ts";

/**
 * R6 step 4 (20 Dec 2026): "Plan my study". The setting (off until turned on); a subject's saved plan, with the
 * planned topics the student has missed; a new plan from the coach, waiting for approval; the student's answer.
 * With PROVIDER=fake the coach is scripted (no Claude). Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md.
 */

const OFF = "Plan my study is off. Turn it on in My books.";
const firstError = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "That request is not right.";

export function coachRoutes(app: FastifyInstance, deps: { library: Library; provider: ChatProvider; today?: () => string }): void {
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
