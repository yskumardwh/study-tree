import { layer1, mutate } from "../src/answer-check.ts";
import { judge, lessonRules, readLessons } from "./judge.ts";
import { langchainLab, type LcMethod } from "./langchain-retrievers.ts";
import { agenticLab, type R4Method } from "./agentic.ts";
import { answerFor, checkCase, fromSentence, readAnswerCases, type MistakeKind } from "./my-answer.ts";
import { NotCached, openBench, type Bench, type Method } from "../src/retrieval/bench.ts";

/**
 * R1c (19 Dec 2026): promptfoo providers that run study tree's own code on the test bench, so the evals test the real
 * search and the real answer check, not a copy. EVAL_PAID=yes (set by `pnpm eval --yes`) lets them buy what isn't
 * saved yet; otherwise an unsaved step comes back as an error, and nothing is paid.
 */

let bench: Bench | null = null;
const getBench = (): Bench => (bench ??= openBench({ paid: process.env.EVAL_PAID === "yes" }));

interface Context { vars: Record<string, unknown> }
type Result = { output?: string; error?: string };

async function safely(run: () => Promise<unknown>): Promise<Result> {
  try {
    return { output: JSON.stringify(await run()) };
  } catch (err) {
    return { error: err instanceof NotCached ? err.message : `Failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Search suite: the pages a method would send Claude for one test question. config.method: words or smart. */
export class SearchProvider {
  constructor(private readonly options: { id?: string; config?: { method?: Method | LcMethod | R4Method } } = {}) {}
  id(): string {
    return this.options.id ?? `study-tree-search-${this.options.config?.method ?? "words"}`;
  }
  async callApi(_prompt: string, context: Context): Promise<Result> {
    return safely(async () => {
      const b = getBench();
      const q = b.questions.find((x) => x.id === context.vars.qid)!;
      const method = this.options.config?.method ?? "words";
      // R4: today (both books), the book filter, the agent.
      if (method.startsWith("r4-")) {
        r4 ??= agenticLab(b, process.env.EVAL_PAID === "yes");
        const run = await r4.find(q, method as R4Method);
        return { method, refs: run.refs, weak: run.weak, books: run.books, searches: run.searches, ms: run.ms, usd: run.inputTokens * 0.1e-6 + run.outputTokens * 0.5e-6 };
      }
      // R3: LangChain's retrievers, on the same bench.
      if (method.startsWith("lc-")) {
        lab ??= langchainLab(b, process.env.EVAL_PAID === "yes");
        return { method, ...(await lab.find(q, method as LcMethod)) };
      }
      const started = performance.now();
      const found = await b.find(q, method as Method);
      return { method, ...found, ms: performance.now() - started };
    });
  }
}

let lab: ReturnType<typeof langchainLab> | null = null;
let r4: ReturnType<typeof agenticLab> | null = null;

/** R2 check my answer: one answer (correct, or with one planted mistake), checked; the claims and their verdicts. */
export class MyAnswerProvider {
  constructor(private readonly options: { id?: string } = {}) {}
  id(): string {
    return this.options.id ?? "study-tree-my-answer";
  }
  async callApi(_prompt: string, context: Context): Promise<Result> {
    return safely(async () => {
      const c = readAnswerCases()!.find((x) => x.topic === context.vars.topic)!;
      const kind = String(context.vars.kind) as "correct" | MistakeKind;
      const { answer, planted } = answerFor(c, kind);
      const r = await checkCase(c, answer, process.env.EVAL_PAID === "yes");
      return {
        kind,
        planted,
        claims: r.claims.map((x) => ({ quote: x.quote, claim: x.claim, verdict: x.verdict, rule: x.rule ?? null, target: planted ? fromSentence(x, planted) : false })),
      };
    });
  }
}

/** Teaching suite: one lesson, the free rules on it, and the Haiku judge's three answers. */
export class TeachingProvider {
  constructor(private readonly options: { id?: string } = {}) {}
  id(): string {
    return this.options.id ?? "study-tree-teaching";
  }
  async callApi(_prompt: string, context: Context): Promise<Result> {
    return safely(async () => {
      const lesson = readLessons().find((l) => l.id === context.vars.lid)!;
      const rules = lessonRules(lesson);
      const verdict = await judge(lesson, process.env.EVAL_PAID === "yes");
      return { rules, judge: verdict };
    });
  }
}

/** Answer-check suite: one saved answer, as it is or with one planted mistake, checked as the app checks it. */
export class AnswerCheckProvider {
  constructor(private readonly options: { id?: string } = {}) {}
  id(): string {
    return this.options.id ?? "study-tree-answer-check";
  }
  async callApi(_prompt: string, context: Context): Promise<Result> {
    return safely(async () => {
      const b = getBench();
      const saved = b.answers[String(context.vars.qid)]!;
      const sent = b.sentPages(saved.refs);
      const kind = String(context.vars.kind);
      const planted = kind === "real" ? null : mutate(saved.answer, sent).find((m) => m.kind === kind)!;
      const answer = planted ? planted.answer : saved.answer;
      const l1 = layer1({ answer, sent, weakMatch: false });
      const l2 = await b.check(l1.sentences, answer, sent);
      // The planted sentence, found as the Step 5 runner finds it.
      const target = planted ? l1.sentences.find((s) => s.text.includes(planted.marker.slice(0, 60)) || planted.marker.includes(s.text.slice(0, 60))) : undefined;
      return {
        kind,
        cited: l1.sentences.filter((s) => s.labels.length).length,
        rules: l1.issues.map((i) => ({ rule: i.rule, sentence: i.sentence })),
        verdicts: l2.checks.map((c) => ({ n: c.n, verdict: c.verdict, reason: c.reason })),
        target: target?.n ?? null,
      };
    });
  }
}


