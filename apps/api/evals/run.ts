import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RETRIEVAL_DIR } from "../src/retrieval/common.ts";
import { SPEND_LOG } from "../src/retrieval/bench.ts";
import { TOPIC_IDS, makeAnswerCases, readAnswerCases } from "./my-answer.ts";

/**
 * R1c (19 Dec 2026): the eval suites, one command.
 *   pnpm eval search            free: runs what is saved, and says what isn't (with an estimate)
 *   pnpm eval answer-check      the same for the answer check
 *   pnpm eval all               both
 *   add --yes                   buys what isn't saved yet (Voyage reranks, Haiku checks), then runs
 * Each complete run is compared with the last one: every score, and every case that changed from pass to fail or back.
 * promptfoo runs with its telemetry, update check and sharing off; its own files stay in data/retrieval-set/evals.
 */

const args = process.argv.slice(2);
const paid = args.includes("--yes");
const which = args.find((a) => !a.startsWith("--")) ?? "all";
const SUITES = ["search", "answer-check", "teaching", "check-my-answer", "langchain", "agentic"] as const;
const suites = which === "all" ? [...SUITES] : SUITES.filter((s) => s === which);
if (!suites.length) {
  console.log(`Unknown suite "${which}". Use search, answer-check, teaching, check-my-answer, langchain, agentic or all.`);
  process.exit(1);
}

const HERE = fileURLToPath(new URL(".", import.meta.url));
const OUT = `${RETRIEVAL_DIR}/evals`;
mkdirSync(OUT, { recursive: true });
/** promptfoo started with this same Node, so no shell is needed on Windows. */
const PF_DIR = fileURLToPath(new URL("../node_modules/promptfoo/", import.meta.url));
const pfBin = (JSON.parse(readFileSync(`${PF_DIR}package.json`, "utf8")) as { bin: string | Record<string, string> }).bin;
const bin = PF_DIR + (typeof pfBin === "string" ? pfBin : (pfBin.promptfoo ?? Object.values(pfBin)[0]!));

/** Rough cost of one unsaved step: a rerank reads about 20 pages (≈ 20,000 tokens); a Haiku check about 6,000 in, 600 out. */
const ESTIMATE = { rerank: 20_000 * (0.02 / 1e6), check: 6_000 * (0.1 / 1e6) + 600 * (0.5 / 1e6), judge: 12_000 * (0.1 / 1e6) + 900 * (0.5 / 1e6), myAnswer: 40_000 * (0.1 / 1e6) + 3_000 * (0.5 / 1e6), writeAnswers: 0.035, rewrite: 300 * (0.1 / 1e6) + 250 * (0.5 / 1e6), route: 8_000 * (0.1 / 1e6) + 300 * (0.5 / 1e6) + 0.0004 };

interface Row { description: string; provider: string; pass: boolean; error: string | null; scores: Record<string, number> }
interface Summary { date: string; totals: Record<string, Record<string, { sum: number; n: number }>>; cases: Record<string, boolean> }

for (const suite of suites) {
  const started = Date.now();
  // R2: the answers are written once by Sonnet before the suite can run.
  if (suite === "check-my-answer" && (readAnswerCases()?.length ?? 0) < TOPIC_IDS.length) {
    if (!paid) {
      const missing = TOPIC_IDS.length - (readAnswerCases()?.length ?? 0);
      console.log(`\n## check-my-answer: the answers are not written yet. Sonnet writes ${missing} (about $${(missing * ESTIMATE.writeAnswers).toFixed(2)}),`);
      console.log(`then ${missing * 6} checks run (about $${(missing * 6 * ESTIMATE.myAnswer).toFixed(2)}). Run again with --yes.`);
      continue;
    }
    await makeAnswerCases();
  }
  const file = `${OUT}/${suite}-latest.json`;
  const res = spawnSync(process.execPath, [bin, "eval", "-c", `${suite}.yaml`, "--no-cache", "--no-progress-bar", "--no-table", "-o", file], {
    cwd: HERE,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      EVAL_PAID: paid ? "yes" : "no",
      // R3: LangChain traces every retriever call by itself when tracing is on; off here, so 488 runs don't flood
      // LangSmith or slow the timings.
      ...(suite === "langchain" || suite === "agentic" ? { LANGSMITH_TRACING: "false", LANGCHAIN_TRACING_V2: "false" } : {}),
      PROMPTFOO_DISABLE_TELEMETRY: "1",
      PROMPTFOO_DISABLE_UPDATE: "1",
      PROMPTFOO_DISABLE_SHARING: "1",
      PROMPTFOO_CONFIG_DIR: `${OUT}/promptfoo`,
    },
  });
  if (!existsSync(file)) {
    console.log(`${suite}: promptfoo did not finish (exit ${res.status}).`);
    process.exitCode = 1;
    continue;
  }
  const raw = JSON.parse(readFileSync(file, "utf8")) as {
    results: { results: { description?: string; testCase?: { description?: string }; provider: { label?: string; id: string }; success: boolean; error?: string; response?: { error?: string }; namedScores?: Record<string, number> }[] };
  };
  const rows: Row[] = raw.results.results.map((r) => ({
    description: r.testCase?.description ?? r.description ?? "?",
    provider: r.provider.label ?? r.provider.id,
    pass: r.success,
    error: r.response?.error ?? null,
    scores: r.namedScores ?? {},
  }));

  // What this run bought, from the spend log the providers write.
  const spent = existsSync(SPEND_LOG)
    ? readFileSync(SPEND_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { at: number; usd: number }).filter((e) => e.at >= started).reduce((n, e) => n + e.usd, 0)
    : 0;
  const unsaved = rows.filter((r) => r.error?.includes("is not saved yet"));
  const failed = rows.filter((r) => r.error && !r.error.includes("is not saved yet"));
  console.log(`\n## ${suite}: ${rows.length} cases. Spent this run: $${spent.toFixed(4)}${spent ? " (list prices)" : ""}.`);
  if (failed.length) console.log(`${failed.length} cases failed to run, e.g. ${failed[0]!.description}: ${failed[0]!.error}`);
  if (unsaved.length) {
    const reranks = unsaved.filter((r) => r.error!.startsWith("A rerank") || r.error!.startsWith("A question vector")).length;
    const rewrites = unsaved.filter((r) => r.error!.startsWith("A Haiku rewrite")).length;
    const routes = unsaved.filter((r) => r.error!.startsWith("A Haiku routing")).length;
    const checks = unsaved.filter((r) => r.error!.startsWith("A Haiku check")).length;
    const judged = unsaved.filter((r) => r.error!.startsWith("A judge verdict")).length;
    const mine = unsaved.filter((r) => r.error!.startsWith("A my-answer check")).length;
    const usd = reranks * ESTIMATE.rerank + checks * ESTIMATE.check + judged * ESTIMATE.judge + mine * ESTIMATE.myAnswer + rewrites * ESTIMATE.rewrite + routes * ESTIMATE.route;
    console.log(`${unsaved.length} cases need steps not saved yet (${reranks} Voyage reranks, ${checks} Haiku checks, ${judged} judge verdicts, ${mine} answer checks, ${rewrites} Haiku rewrites, ${routes} routing runs): about $${usd.toFixed(2)}.`);
    console.log(paid ? "Some steps were still not bought; see the errors above." : "Run again with --yes to buy them. The scores below leave those cases out.");
  }

  // Totals per provider and score, over the cases that ran.
  const totals: Summary["totals"] = {};
  for (const r of rows.filter((x) => !x.error)) {
    const t = (totals[r.provider] ??= {});
    for (const [k, v] of Object.entries(r.scores)) {
      const s = (t[k] ??= { sum: 0, n: 0 });
      s.sum += v;
      s.n++;
    }
  }
  const lastFile = `${OUT}/${suite}-summary.json`;
  const last = existsSync(lastFile) ? (JSON.parse(readFileSync(lastFile, "utf8")) as Summary) : null;
  const show = (s: { sum: number; n: number } | undefined) => (s ? (Number.isInteger(s.sum) ? `${s.sum}/${s.n}` : `${((100 * s.sum) / s.n).toFixed(0)}%`) : "-");
  console.log(`\n| | score | this run | last run${last ? ` (${last.date})` : ""} |\n| --- | --- | --- | --- |`);
  for (const [provider, t] of Object.entries(totals)) {
    for (const [k, s] of Object.entries(t)) {
      const before = last?.totals[provider]?.[k];
      const moved = before && before.n === s.n && before.sum !== s.sum ? (s.sum > before.sum ? " ▲" : " ▼") : "";
      console.log(`| ${provider} | ${k} | ${show(s)}${moved} | ${show(before)} |`);
    }
  }

  // Teaching: the judge's scores count only once it agrees with a person on at least 8 of 10 lessons.
  if (suite === "teaching" && Object.keys(totals).length) {
    const agree = Object.values(totals)[0]!["agrees with person: all 3"];
    console.log(
      !agree
        ? "\nJudge: NOT YET TRUSTED. No person's marks yet (marks-v1.json in data/retrieval-set/evals)."
        : agree.sum >= 0.8 * agree.n
          ? `\nJudge: trusted. It agrees with the person on all three questions for ${agree.sum} of ${agree.n} lessons.`
          : `\nJudge: NOT TRUSTED. It agrees with the person on all three questions for only ${agree.sum} of ${agree.n} lessons (needs 8 of 10). Read where they differ before changing the judge's prompt.`,
    );
  }

  const cases: Summary["cases"] = {};
  for (const r of rows.filter((x) => !x.error)) cases[`${r.provider} | ${r.description}`] = r.pass;
  if (last) {
    const changed = Object.entries(cases).filter(([k, v]) => k in last.cases && last.cases[k] !== v);
    console.log(changed.length ? `\nChanged since the last run:\n${changed.map(([k, v]) => `- ${v ? "now passes" : "NOW FAILS"}: ${k}`).join("\n")}` : "\nNo case changed since the last run.");
  }
  // Only a complete run becomes the one to compare with next time.
  if (!unsaved.length && !failed.length) {
    writeFileSync(lastFile, JSON.stringify({ date: new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }), totals, cases } satisfies Summary, null, 1));
    console.log(`\nSaved as the run to compare with next time. Details: promptfoo view (in apps/api/evals).`);
  }
}
