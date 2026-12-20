/**
 * R1c: free grading, in JavaScript. Each returns a promptfoo grading result; named scores become the report's
 * columns (first page right, right page in the top 3 sent, right page sent; caught, false alarms).
 */

interface Ctx { vars: Record<string, string> }
type Grade = { pass: boolean; score: number; reason: string; namedScores?: Record<string, number> };

export function searchGrade(output: string, context: Ctx): Grade {
  const { refs, weak, method } = JSON.parse(output) as { refs: string[]; weak: boolean; method: string };
  const groups = JSON.parse(context.vars.groups!) as string[][];
  if (groups.length === 0) {
    // Not in the book: nothing can be "right"; smarter search should call it a weak match (word search has no such signal).
    if (!method.startsWith("smart")) return { pass: true, score: 1, reason: "not in the book (word search gives no weak-match signal)" };
    return { pass: true, score: 1, reason: weak ? "not in the book: marked weak" : "not in the book: not marked weak", namedScores: { "off-topic marked weak": weak ? 1 : 0 } };
  }
  const right = new Set(groups.flat());
  const at = refs.findIndex((r) => right.has(r)) + 1;
  const first = at === 1 ? 1 : 0;
  const top3 = at >= 1 && at <= 3 ? 1 : 0;
  const sent = at >= 1 ? 1 : 0;
  return {
    pass: sent === 1,
    score: sent,
    reason: at ? `right page sent, at place ${at} (${refs.join(", ")})` : `right page not sent (${refs.join(", ") || "nothing"})`,
    namedScores: { first, "top 3": top3, sent },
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
