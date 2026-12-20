import { describe, expect, it } from "vitest";
import { checkGrade, myAnswerGrade, searchGrade, teachingGrade } from "./grade.ts";
import { fromSentence } from "./my-answer.ts";

/** R1c: the free graders, so a mistake in grading can't quietly change the eval's numbers. */
describe("eval grading", () => {
  const groups = JSON.stringify([["anatomy:10", "anatomy:11"], ["anatomy:40"]]);
  it("search: first, top 3 and sent, from the pages a method would send", () => {
    expect(searchGrade(JSON.stringify({ method: "words", refs: ["anatomy:11", "x:1"], weak: false }), { vars: { groups } }).namedScores).toEqual({ first: 1, "top 3": 1, sent: 1, "every part sent": 0 });
    expect(searchGrade(JSON.stringify({ method: "smart", refs: ["x:1", "x:2", "x:3", "anatomy:40"], weak: false }), { vars: { groups } }).namedScores).toEqual({ first: 0, "top 3": 0, sent: 1, "every part sent": 0 });
    // R4: every part, the right book, and how many pages the routing sent.
    const both = searchGrade(JSON.stringify({ method: "r4-agent", refs: ["anatomy:11", "anatomy:40"], weak: false, books: ["anatomy"] }), { vars: { groups } }).namedScores;
    expect(both).toMatchObject({ "every part sent": 1, "right book": 1, "pages sent": 2 });
    expect(searchGrade(JSON.stringify({ method: "r4-filter", refs: ["x:1"], weak: false, books: ["biology"] }), { vars: { groups } }).namedScores).toMatchObject({ "right book": 0 });
    expect(searchGrade(JSON.stringify({ method: "smart", refs: ["x:1"], weak: false }), { vars: { groups } }).pass).toBe(false);
  });
  it("search: off-topic questions score the weak-match signal for smarter search only", () => {
    const none = { vars: { groups: "[]" } };
    expect(searchGrade(JSON.stringify({ method: "smart", refs: ["x:1"], weak: true }), none).namedScores).toEqual({ "off-topic marked weak": 1 });
    expect(searchGrade(JSON.stringify({ method: "words", refs: ["x:1"], weak: false }), none).namedScores).toBeUndefined();
    expect(searchGrade(JSON.stringify({ method: "r4-agent", refs: [], weak: true, books: [] }), none).namedScores).toEqual({ "off-topic marked weak": 1 });
  });
  it("answer check: a planted mistake is caught by the rules or by Haiku's no or partly on its sentence", () => {
    const planted = (rules: number[], verdict: string) =>
      checkGrade(JSON.stringify({ kind: "wrong page", cited: 3, rules: rules.map((s) => ({ rule: "r", sentence: s })), verdicts: [{ n: 2, verdict, reason: "" }], target: 2 }));
    expect(planted([], "yes").pass).toBe(false);
    expect(planted([], "partly").pass).toBe(true);
    expect(planted([2], "yes").pass).toBe(true);
    expect(planted([1], "yes").pass).toBe(false);
    expect(planted([], "no").namedScores).toEqual({ "caught: wrong page": 1, "Haiku no: wrong page": 1 });
  });
  it("answer check: a real answer passes only with no marks; its score is the share fully supported", () => {
    const real = checkGrade(JSON.stringify({ kind: "real", cited: 4, rules: [], verdicts: [{ n: 1, verdict: "yes" }, { n: 2, verdict: "yes" }, { n: 3, verdict: "partly" }, { n: 4, verdict: "yes" }], target: null }));
    expect(real).toMatchObject({ pass: true, score: 0.75 });
    expect(checkGrade(JSON.stringify({ kind: "real", cited: 1, rules: [], verdicts: [{ n: 1, verdict: "no", reason: "x" }], target: null })).pass).toBe(false);
  });
  it("teaching: judge answers become scores; with a person's marks, agreement is scored per question and for all 3", () => {
    const out = JSON.stringify({ rules: { cited: 9, issues: [] }, judge: { correct: "yes", clear: "mostly", outside: "none" } });
    expect(teachingGrade(out, { vars: { marks: "" } }).namedScores).toEqual({ "rules: clean": 1, "judge: correct": 1, "judge: clear": 0.5, "judge: outside": 1 });
    const agreeing = teachingGrade(out, { vars: { marks: JSON.stringify({ correct: "yes", clear: "mostly", outside: "none", note: "" }) } });
    expect(agreeing.namedScores?.["agrees with person: all 3"]).toBe(1);
    const differing = teachingGrade(out, { vars: { marks: JSON.stringify({ correct: "yes", clear: "yes", outside: "none", note: "" }) } });
    expect(differing.namedScores).toMatchObject({ "agrees with person: clear": 0, "agrees with person: correct": 1, "agrees with person: all 3": 0 });
    expect(differing.reason).toContain("person said clear: yes");
    expect(teachingGrade(JSON.stringify({ rules: { cited: 9, issues: [{ rule: "r", detail: "d" }] }, judge: { correct: "no", clear: "no", outside: "a lot" } }), { vars: { marks: "" } }).pass).toBe(false);
  });
  it("check my answer: a planted mistake is caught when its claim is not green, right colour when red or grey as expected", () => {
    const claims = (target: string, other = "supported") => [{ claim: "a", verdict: other, target: false }, { claim: "b", verdict: target, target: true }];
    expect(myAnswerGrade(JSON.stringify({ kind: "wrong number", planted: "x", claims: claims("contradicts") })).namedScores).toMatchObject({ "caught: all": 1, "right colour: all": 1 });
    expect(myAnswerGrade(JSON.stringify({ kind: "outside fact", planted: "x", claims: claims("contradicts") })).namedScores).toMatchObject({ "caught: all": 1, "right colour: all": 0 });
    expect(myAnswerGrade(JSON.stringify({ kind: "wrong term", planted: "x", claims: claims("supported") })).pass).toBe(false);
    const correct = myAnswerGrade(JSON.stringify({ kind: "correct", planted: null, claims: claims("contradicts").map((c) => ({ ...c, target: false })) }));
    expect(correct).toMatchObject({ pass: false, namedScores: { "correct: claims": 2, "correct: red claims": 1, "correct: green claims": 1 } });
  });

  it("check my answer: a claim comes from the planted sentence by its quote, or most of its words", () => {
    const s = "The heart beats about 90 times a minute at rest.";
    expect(fromSentence({ quote: "beats about 90 times", claim: "x" }, s)).toBe(true);
    expect(fromSentence({ quote: "", claim: "The heart beats 90 times a minute" }, s)).toBe(true);
    expect(fromSentence({ quote: "", claim: "Osteoclasts break down bone" }, s)).toBe(false);
  });
});
