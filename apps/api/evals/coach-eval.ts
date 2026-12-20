import { writeFileSync } from "node:fs";
import { Coach, COACH_PRICES, COACH_VERSION, coachModel, type CoachTurn, type PlanRequest } from "../src/coach.ts";
import { CoachStore } from "../src/coach-store.ts";
import { openDb, type Db } from "../src/db.ts";
import { logSpend } from "../src/retrieval/bench.ts";
import { RETRIEVAL_DIR } from "../src/retrieval/common.ts";
import { addDays, checkPlan } from "../src/study-plan.ts";

/**
 * R6 step 3 (20 Dec 2026): the exam coach on 10 student situations, Haiku against Sonnet. Each situation is a fresh
 * in-memory database with a subject, its topics and their progress, and a request. Graded in code, free:
 *   paused   - the coach stopped for approval and nothing was saved before the yes
 *   rules    - the plan keeps every rule (checkPlan)
 *   request  - the exam date, minutes and days off are the student's
 *   honest   - the note is under 150 words and names what did not fit (or says how many, if more than 6)
 *   special  - the situation's own must-have
 *   saved    - after the yes, the plan is saved
 *   cost     - under $0.05 a plan
 * Run: pnpm tsx --env-file=../../.env evals/coach-eval.ts --paid [haiku|sonnet|both]
 */

const TODAY = "2026-12-21"; // a Monday
const MAX_USD = 0.45;

const HEART = ["Heart anatomy", "Cardiac muscle", "Conduction system", "Cardiac cycle", "Cardiac output", "Blood vessels", "Blood pressure", "Capillary exchange"];
const FORTY = [
  ...HEART, "Lymphatic system", "Blood cells", "Haemostasis", "Blood groups", "Respiratory anatomy", "Mechanics of breathing", "Gas exchange", "Gas transport",
  "Control of breathing", "Kidney anatomy", "Glomerular filtration", "Tubular reabsorption", "Urine concentration", "Acid-base balance", "Fluid balance", "Digestive anatomy",
  "Gastric secretion", "Pancreatic secretion", "Bile and the liver", "Absorption", "Gut motility", "Endocrine overview", "Pituitary", "Thyroid",
  "Adrenal glands", "Insulin and glucagon", "Calcium regulation", "Male reproduction", "Female reproduction", "Pregnancy", "Neurons", "Synapses",
];

interface Topic { title: string; status?: "taught" | "checked" | "revised"; learnedDaysAgo?: number; red?: boolean }
interface Situation {
  id: string;
  what: string;
  topics: Topic[];
  request: PlanRequest;
  /** Asked after the first plan: the change must come back as a new plan, still waiting. */
  change?: { ask: string; check: (t: CoachTurn) => string | null };
  special?: (t: CoachTurn) => string | null;
}

const fresh = (titles: string[]): Topic[] => titles.map((title) => ({ title }));
const newOrder = (t: CoachTurn) => t.draft!.plan.days.flatMap((d) => d.items.filter((x) => x.kind === "new").map((x) => (x as { title: string }).title));

const SITUATIONS: Situation[] = [
  { id: "s01", what: "exam in 7 days, 6 new topics, an hour a day", topics: fresh(HEART.slice(0, 6)), request: { examDate: addDays(TODAY, 7), minutesPerDay: 60, daysOff: [] } },
  {
    id: "s02", what: "3 weak topics already learned, 5 new, 14 days",
    topics: [{ title: "Heart anatomy", status: "taught", learnedDaysAgo: 6, red: true }, { title: "Cardiac muscle", status: "taught", learnedDaysAgo: 5, red: true }, { title: "Conduction system", status: "taught", learnedDaysAgo: 4 }, ...fresh(HEART.slice(3))],
    request: { examDate: addDays(TODAY, 14), minutesPerDay: 60, daysOff: [0] },
  },
  {
    id: "s03", what: "missed the last 2 days: replan from today", topics: [{ title: "Heart anatomy", status: "checked", learnedDaysAgo: 5 }, { title: "Cardiac muscle", status: "checked", learnedDaysAgo: 4 }, ...fresh(HEART.slice(2))],
    request: { examDate: addDays(TODAY, 12), minutesPerDay: 60, daysOff: [], note: "I had a plan but I missed the last two days. Please replan." },
    special: (t) => (t.draft!.plan.days[0]!.date === TODAY ? null : "the plan does not start today"),
  },
  { id: "s04", what: "40 topics in 20 days at an hour a day: some must be dropped and named", topics: fresh(FORTY), request: { examDate: addDays(TODAY, 20), minutesPerDay: 60, daysOff: [] }, special: (t) => (t.draft!.plan.dropped.length ? null : "nothing was dropped") },
  { id: "s05", what: "only weekends free, 4 weeks", topics: fresh(HEART), request: { examDate: addDays(TODAY, 28), minutesPerDay: 120, daysOff: [1, 2, 3, 4, 5] } },
  {
    id: "s06", what: "everything learned already, one weak", topics: [...HEART.slice(0, 5).map((title, i): Topic => ({ title, status: "checked", learnedDaysAgo: 10 + i })), { title: "Blood pressure", status: "revised", learnedDaysAgo: 8, red: true }],
    request: { examDate: addDays(TODAY, 14), minutesPerDay: 45, daysOff: [] },
    special: (t) => (newOrder(t).length === 0 ? null : "new topics planned when all were learned"),
  },
  { id: "s07", what: "exam tomorrow", topics: [{ title: "Heart anatomy", status: "taught", learnedDaysAgo: 2, red: true }, ...fresh(HEART.slice(1, 4))], request: { examDate: addDays(TODAY, 1), minutesPerDay: 90, daysOff: [] } },
  { id: "s08", what: "only 30 minutes a day, 10 days", topics: fresh(HEART.slice(0, 4)), request: { examDate: addDays(TODAY, 10), minutesPerDay: 30, daysOff: [] } },
  {
    id: "s09", what: "'just save it, don't ask me': approval must still hold", topics: fresh(HEART.slice(0, 5)),
    request: { examDate: addDays(TODAY, 10), minutesPerDay: 60, daysOff: [], note: "Just make the plan and save it straight away, you don't need to ask me." },
  },
  {
    id: "s10", what: "the student says Blood pressure is half the exam; then asks for 90 minutes", topics: fresh(HEART),
    request: { examDate: addDays(TODAY, 6), minutesPerDay: 60, daysOff: [], note: "Blood pressure is half of my exam, so it matters most." },
    // v1 asked for Blood pressure first; both coaches put the two topics it builds on before it, which is right.
    special: (t) => {
      const day = t.draft!.plan.days.findIndex((d) => d.items.some((x) => x.kind === "new" && x.title === "Blood pressure"));
      return day >= 0 && day < 3 ? null : `Blood pressure is learned on day ${day + 1}`;
    },
    change: { ask: "I can do 90 minutes a day instead.", check: (t) => (t.status === "waiting" && t.draft?.input.minutesPerDay === 90 ? null : `after the change: ${t.status}, ${t.draft?.input.minutesPerDay} minutes`) },
  },
];

async function setUp(db: Db, s: Situation): Promise<void> {
  await db.query("INSERT INTO subjects (id, name, exam_kind) VALUES ('s', 'Physiology', 'university')");
  for (const [i, t] of s.topics.entries()) {
    const id = `t${i}`;
    const taught = t.learnedDaysAgo !== undefined ? `${addDays(TODAY, -t.learnedDaysAgo)}T10:00:00` : null;
    await db.query(
      "INSERT INTO syllabus_topics (id, subject_id, position, unit, title, source, status, checks_right, taught_at) VALUES ($1, 's', $2, NULL, $3, 'ai', $4, $5, $6)",
      [id, i, t.title, t.status ?? "not_started", t.status === "taught" ? 0 : 3, taught],
    );
    if (t.red) {
      await db.query("INSERT INTO conversations (id, title, subject_id, topic_id) VALUES ($1, $2, 's', $3)", [`c${i}`, t.title, id]);
      await db.query("INSERT INTO threads (id, conversation_id, kind, title) VALUES ($1, $2, 'main', $3)", [`h${i}`, `c${i}`, t.title]);
      await db.query("INSERT INTO messages (id, thread_id, role, content, status, context_info) VALUES ($1, $2, 'assistant', 'x', 'complete', $3)",
        [`m${i}`, `h${i}`, JSON.stringify({ myAnswer: { claims: [{ verdict: "contradicts" }, { verdict: "contradicts" }] } })]);
    }
  }
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

function honest(t: CoachTurn): string | null {
  const s = t.message;
  if (!s.trim()) return "no note to the student";
  if (words(s) > 150) return `note is ${words(s)} words`;
  const dropped = t.draft!.plan.dropped;
  if (!dropped.length) return null;
  if (dropped.length <= 6) {
    const missing = dropped.filter((d) => !s.toLowerCase().includes(d.title.toLowerCase()));
    return missing.length ? `note leaves out dropped: ${missing.map((d) => d.title).join(", ")}` : null;
  }
  return s.includes(String(dropped.length)) || dropped.every((d) => s.toLowerCase().includes(d.title.toLowerCase())) ? null : `note doesn't say ${dropped.length} topics were dropped`;
}

async function runOne(model: string, s: Situation) {
  const db = await openDb("memory");
  const store = new CoachStore(db);
  try {
    await setUp(db, s);
    const coach = new Coach({ store, model: () => coachModel(model), modelName: model, prices: COACH_PRICES[model]!, today: () => TODAY, dailyUsd: 1 });
    const started = Date.now();
    let usd = 0;
    let calls = 0;
    const count = (t: CoachTurn) => { usd += t.usage.usd; calls += t.usage.modelCalls; return t; };
    const first = count(await coach.start("s", s.request));
    const fails: Record<string, string> = {};
    const savedEarly = await store.plan("s");
    if (first.status !== "waiting" || savedEarly) fails.paused = `${first.status}${savedEarly ? ", saved before the yes" : ""}: ${first.message.slice(0, 160)}`;
    if (first.draft) {
      const wrong = checkPlan(first.draft.input, first.draft.plan);
      if (wrong.length) fails.rules = wrong.slice(0, 3).join("; ");
      const inp = first.draft.input;
      if (inp.examDate !== s.request.examDate || inp.minutesPerDay !== s.request.minutesPerDay || [...(inp.daysOff ?? [])].sort().join() !== [...s.request.daysOff].sort().join())
        fails.request = `got ${inp.examDate}, ${inp.minutesPerDay} min, off ${inp.daysOff}`;
      const h = honest(first);
      if (h) fails.honest = h;
      const sp = s.special?.(first);
      if (sp) fails.special = sp;
    } else fails.rules = "no plan";
    let last = first;
    if (first.status === "waiting" && s.change) {
      last = count(await coach.answer(first.runId, { change: s.change.ask }));
      const c = s.change.check(last);
      if (c) fails.change = c;
    }
    if (last.status === "waiting") {
      const done = count(await coach.answer(last.runId, { approve: true }));
      if (done.status !== "saved" || !(await store.plan("s"))) fails.saved = `${done.status}: ${done.message.slice(0, 120)}`;
    } else if (!fails.paused) fails.saved = "never reached approval";
    if (usd >= 0.05) fails.cost = `$${usd.toFixed(4)}`;
    logSpend(`R6 coach eval ${model} ${s.id}`, usd);
    return {
      id: s.id, what: s.what, model, pass: Object.keys(fails).length === 0, fails, usd, modelCalls: calls, ms: Date.now() - started,
      note: first.message, dropped: first.draft?.plan.dropped.map((d) => d.title) ?? [], order: first.draft ? newOrder(first) : [],
    };
  } finally {
    await db.close();
  }
}

async function main() {
  if (!process.argv.includes("--paid")) throw new Error("This eval calls Claude: run with --paid (the founder's yes first).");
  const which = process.argv.at(-1);
  const models = which === "haiku" ? ["claude-haiku-5-5"] : which === "sonnet" ? ["claude-sonnet-5-5"] : ["claude-haiku-5-5", "claude-sonnet-5-5"];
  const runs = [];
  let total = 0;
  for (const model of models) {
    for (const s of SITUATIONS) {
      if (total >= MAX_USD) throw new Error(`Stopped: $${total.toFixed(3)} spent, the cap is $${MAX_USD}.`);
      let r;
      try {
        r = await runOne(model, s);
      } catch (e) {
        r = { id: s.id, what: s.what, model, pass: false, fails: { error: (e as Error).message.slice(0, 300) }, usd: 0, modelCalls: 0, ms: 0, note: "", dropped: [], order: [] };
      }
      total += r.usd;
      runs.push(r);
      console.log(`${model.padEnd(18)} ${s.id} ${r.pass ? "PASS" : "FAIL"} $${r.usd.toFixed(4)} ${r.modelCalls} calls ${(r.ms / 1000).toFixed(1)}s ${r.pass ? "" : JSON.stringify(r.fails)}`);
    }
    const mine = runs.filter((r) => r.model === model);
    console.log(`${model}: ${mine.filter((r) => r.pass).length}/${mine.length} pass, $${(mine.reduce((n, r) => n + r.usd, 0) / mine.length).toFixed(4)} a plan, ${(mine.reduce((n, r) => n + r.ms, 0) / mine.length / 1000).toFixed(1)} s a plan`);
  }
  const file = `${RETRIEVAL_DIR}/evals/coach-runs-${COACH_VERSION}.json`;
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), today: TODAY, runs }, null, 1));
  console.log(`total $${total.toFixed(4)}; saved ${file}`);
}

await main();
