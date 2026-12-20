import { MISTAKES, type MistakeKind } from "./my-answer.ts";
/**
 * R1c: free grading, in JavaScript. Each returns a promptfoo grading result; named scores become the report's
 * columns (first page right, right page in the top 3 sent, right page sent; caught, false alarms).
 */

interface Ctx { vars: Record<string, string> }
type Grade = { pass: boolean; score: number; reason: string; namedScores?: Record<string, number> };

export function searchGrade(output: string, context: Ctx): Grade {
  const { refs, weak, method, books } = JSON.parse(output) as { refs: string[]; weak: boolean; method: string; books?: string[] };
  const groups = JSON.parse(context.vars.groups!) as string[][];
  if (groups.length === 0) {
    // Not in the book: nothing can be "right"; smarter search should call it a weak match (word search has no such signal).
    if (!method.startsWith("smart") && !method.startsWith("r4")) return { pass: true, score: 1, reason: "not in the book (word search gives no weak-match signal)" };
    return { pass: true, score: 1, reason: weak ? "not in the book: marked weak" : "not in the book: not marked weak", namedScores: { "off-topic marked weak": weak ? 1 : 0 } };
  }
  const right = new Set(groups.flat());
  const at = refs.findIndex((r) => right.has(r)) + 1;
  const first = at === 1 ? 1 : 0;
  const top3 = at >= 1 && at <= 3 ? 1 : 0;
  const sent = at >= 1 ? 1 : 0;
  const named: Record<string, number> = { first, "top 3": top3, sent };
  // R4: a question taught in two places needs a right page for every part, not just one.
  if (groups.length > 1) named["every part sent"] = groups.every((g) => g.some((r) => refs.includes(r))) ? 1 : 0;
  // R4: did the routing pick the book(s) the right pages are in? (Both-book questions need both.)
  if (books) {
    const need = new Set(groups.flat().map((r) => r.split(":")[0]!));
    named["right book"] = [...need].every((b) => books.includes(b)) ? 1 : 0;
    named["pages sent"] = refs.length;
  }
  return {
    pass: sent === 1,
    score: sent,
    reason: at ? `right page sent, at place ${at} (${refs.join(", ")})` : `right page not sent (${refs.join(", ") || "nothing"})`,
    namedScores: named,
  };
}

export function checkGrade(output: string): Grade {
  const r = JSON.parse(output) as {
    kind: string; cited: number; rules: { rule: string; sentence: number | null }[];
    verdicts: { n: number; verdict: string; reason: string }[]; target: number | null;
  };
  if (r.kind === "real") {
    const no = r.verdicts.filter((v) => v.verdict === "no");
    const yes = r.verdicts.filter((v) => v.verdict === "yes").length;
    const alarms = no.length + r.rules.length;
    return {
      pass: alarms === 0,
      score: r.cited ? yes / r.cited : 1,
      reason: alarms ? `false alarms: ${[...r.rules.map((x) => x.rule), ...no.map((v) => `Haiku no on ${v.n}: ${v.reason}`)].join("; ")}` : `no marks; ${yes} of ${r.cited} cited sentences fully supported`,
      namedScores: { "real: no false alarm": alarms ? 0 : 1, "real: fully supported": r.cited ? yes / r.cited : 1 },
    };
  }
  const byRules = r.rules.some((x) => x.sentence === r.target);
  const v = r.verdicts.find((x) => x.n === r.target)?.verdict;
  const caught = byRules || v === "no" || v === "partly";
  return {
    pass: caught,
    score: caught ? 1 : 0,
    reason: `${r.kind}: rules ${byRules ? "caught it" : "missed it"}; Haiku said ${v ?? "nothing"}`,
    namedScores: { [`caught: ${r.kind}`]: caught ? 1 : 0, [`Haiku no: ${r.kind}`]: v === "no" ? 1 : 0 },
  };
}

const LEVEL: Record<string, number> = { yes: 1, mostly: 0.5, no: 0, none: 1, "a little": 0.5, "a lot": 0 };
const JUDGED = ["correct", "clear", "outside"] as const;

/**
 * Teaching: passes when the free rules find nothing. The judge's answers become scores (yes 1, mostly 0.5, no 0).
 * With a person's marks, each question scores agreement, and "judge agrees on all 3" is the calibration score:
 * the judge is trusted when it reaches 8 of 10.
 */
export function teachingGrade(output: string, context: Ctx): Grade {
  const r = JSON.parse(output) as { rules: { cited: number; issues: { rule: string; detail: string }[] }; judge: Record<string, string> };
  const scores: Record<string, number> = { "rules: clean": r.rules.issues.length ? 0 : 1 };
  for (const q of JUDGED) scores[`judge: ${q}`] = LEVEL[r.judge[q]!] ?? 0;
  const why = [`${r.rules.issues.length} rule issues`, ...JUDGED.map((q) => `judge ${q}: ${r.judge[q]}`)];
  if (context.vars.marks) {
    const m = JSON.parse(context.vars.marks) as Record<string, string | null>;
    let all = 1;
    for (const q of JUDGED) {
      const agree = m[q] !== null && m[q] === r.judge[q] ? 1 : 0;
      scores[`agrees with person: ${q}`] = agree;
      if (!agree) all = 0;
      if (!agree) why.push(`person said ${q}: ${m[q]}`);
    }
    scores["agrees with person: all 3"] = all;
  }
  return { pass: r.rules.issues.length === 0, score: (scores["judge: correct"]! + scores["judge: clear"]! + scores["judge: outside"]!) / 3, reason: why.join("; "), namedScores: scores };
}

/**
 * R2 eval 1. A correct answer: "no red on correct claims" (the share of its claims not marked contradicts) and
 * "green on correct claims". A planted mistake: "caught" when a claim from the planted sentence is not green,
 * "right colour" when one is red for a contradiction or grey for an outside fact.
 */
export function myAnswerGrade(output: string): Grade {
  const r = JSON.parse(output) as { kind: string; planted: string | null; claims: { claim: string; verdict: string; target: boolean }[] };
  const n = r.claims.length;
  if (r.kind === "correct") {
    const red = r.claims.filter((c) => c.verdict === "contradicts");
    const green = r.claims.filter((c) => c.verdict === "supported").length;
    return {
      pass: red.length === 0,
      score: n ? 1 - red.length / n : 1,
      reason: `${n} claims: ${green} supported, ${red.length} contradicts${red.length ? ` (${red.map((c) => c.claim).join("; ")})` : ""}`,
      namedScores: { "correct: claims": n, "correct: red claims": red.length, "correct: green claims": green },
    };
  }
  const want = MISTAKES[r.kind as MistakeKind];
  const targets = r.claims.filter((c) => c.target);
  const caught = targets.some((c) => c.verdict !== "supported") ? 1 : 0;
  const colour = targets.some((c) => c.verdict === want) ? 1 : 0;
  return {
    pass: caught === 1,
    score: caught,
    reason: targets.length ? `planted claims: ${targets.map((c) => `${c.verdict} (${c.claim})`).join("; ")}` : "no claim came from the planted sentence",
    namedScores: { [`caught: ${r.kind}`]: caught, "caught: all": caught, "right colour: all": colour, "planted sentence found": targets.length ? 1 : 0 },
  };
}
