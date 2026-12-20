import { mutate } from "../src/answer-check.ts";
import { openBench } from "../src/retrieval/bench.ts";
import { readLessons, readMarks } from "./judge.ts";
import { MISTAKES, readAnswerCases } from "./my-answer.ts";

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

/** The marked lessons (lessons-v1.json, from make-marking-sheet.ts), each with a person's marks when there are any. */
export function teachingCases() {
  const marks = readMarks();
  return readLessons().map((l) => ({
    description: `${l.id} ${l.title}`,
    vars: { lid: l.id, marks: marks?.[l.id] ? JSON.stringify(marks[l.id]) : "" },
  }));
}

/** R2 eval 1: each topic's correct answer, and one copy per planted mistake (my-answer-cases-v1.json). */
export function myAnswerCases() {
  return (readAnswerCases() ?? []).flatMap((a) =>
    (["correct", ...Object.keys(MISTAKES)] as string[])
      .filter((kind) => kind === "correct" || a.mistakes.some((m) => m.kind === kind))
      .map((kind) => ({ description: `${a.topic} ${a.title}: ${kind}`, vars: { topic: a.topic, kind } })),
  );
}
