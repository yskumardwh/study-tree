import { mutate } from "../src/answer-check.ts";
import { openBench } from "../src/retrieval/bench.ts";

/** R1c: the test cases, made from the test set and the saved answers (free: nothing is bought here). */

export function searchCases() {
  const b = openBench({ paid: false });
  return b.questions.map((q) => ({
    description: `${q.id} ${q.kind}: ${q.q}`,
    vars: { qid: q.id, kind: q.kind, groups: JSON.stringify(q.groups) },
  }));
}

export function answerCheckCases() {
  const b = openBench({ paid: false });
  const cases: { description: string; vars: Record<string, string> }[] = [];
  for (const [qid, saved] of Object.entries(b.answers)) {
    cases.push({ description: `${qid} real answer`, vars: { qid, kind: "real" } });
    for (const m of mutate(saved.answer, b.sentPages(saved.refs))) {
      cases.push({ description: `${qid} planted: ${m.kind} (${m.detail})`, vars: { qid, kind: m.kind } });
    }
  }
  return cases;
}
