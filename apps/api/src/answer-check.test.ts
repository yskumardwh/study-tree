import { describe, expect, it } from "vitest";
import { CHECK_SYSTEM, CheckSchema, layer1, marksFor, mutate, numbersIn, sentences } from "./answer-check.ts";
import { BOOK_RULES, withBook } from "./book.ts";

const sent = [
  { label: "Anatomy p. 807", text: "Stroke volume will normally be in the range of 70–80 mL. The semilunar valves close." },
  { label: "Anatomy p. 808", text: "Heart rate is about 75 beats per minute at rest." },
];

describe("answer check, layer 1", () => {
  it("keeps citations with their sentence, also on the next line", () => {
    const ss = sentences("Stroke volume is 70–80 mL [Anatomy p. 807]. Heart rate is 75 bpm.\n[Anatomy p. 808]");
    expect(ss.map((s) => s.labels)).toEqual([["Anatomy p. 807"], ["Anatomy p. 808"]]);
  });

  it("checks numbers of two or more digits, not list markers or citations", () => {
    expect(numbersIn("1. Stroke volume is 70–80 mL, about 5 beats [Anatomy p. 807]")).toEqual(["70", "80"]);
  });

  it("passes a faithful answer", () => {
    const r = layer1({ answer: "Stroke volume is 70–80 mL [Anatomy p. 807].", sent, weakMatch: false });
    expect(r.issues).toEqual([]);
  });

  it("flags a page that wasn't sent and a number not on the cited page", () => {
    const r = layer1({ answer: "Stroke volume is 95 mL [Anatomy p. 807]. Valves close [Anatomy p. 900].", sent, weakMatch: false });
    expect(r.issues.map((i) => i.rule)).toEqual(["number not on page", "page not sent"]);
  });

  it("accepts a number the page writes in words", () => {
    const words = [{ label: "Anatomy p. 1154", text: "Ninety-nine percent of this filtrate is returned to the circulation." }];
    expect(layer1({ answer: "About 99 percent goes back [Anatomy p. 1154].", sent: words, weakMatch: false }).issues).toEqual([]);
  });

  it("wants 'Not in your material' when search found only weak matches", () => {
    expect(layer1({ answer: "Paracetamol's limit is 4 g.", sent, weakMatch: true }).issues[0]?.rule).toBe("should say not in material");
    expect(layer1({ answer: "Not in your material: the limit is 4 g.", sent, weakMatch: true }).issues).toEqual([]);
  });
});

describe("planted mistakes", () => {
  const good = "Stroke volume is 70–80 mL [Anatomy p. 807]. At rest the heart beats about 75 times a minute [Anatomy p. 808].";
  const ms = mutate(good, sent);

  it("plants a wrong number, a wrong page and an outside fact", () => {
    expect(ms.map((m) => m.kind)).toEqual(["wrong number", "wrong page", "outside fact"]);
  });

  it("layer 1 catches a wrong number, and a moved citation only when the sentence has numbers", () => {
    const issues = (k: string, m = ms) => layer1({ answer: m.find((x) => x.kind === k)!.answer, sent, weakMatch: false }).issues;
    expect(issues("wrong number").map((i) => i.rule)).toContain("number not on page");
    expect(issues("wrong page").map((i) => i.rule)).toContain("number not on page");
    const words = mutate("The semilunar valves close [Anatomy p. 807].", sent);
    expect(issues("wrong page", words)).toEqual([]); // only the Haiku check can catch this one
  });
});

describe("marks shown to the student", () => {
  it("marks a rule's finding or a 'no', never a 'partly'", () => {
    const answer = "Stroke volume is 95 mL [Anatomy p. 807]. Valves close [Anatomy p. 807]. Rate is 75 [Anatomy p. 808].";
    const r = layer1({ answer, sent, weakMatch: false });
    const marks = marksFor(r.sentences, r.issues, [
      { n: 2, verdict: "partly", reason: "wording" },
      { n: 3, verdict: "no", reason: "page 808 gives no resting rate" },
    ]);
    expect(marks.map((m) => [m.sentence.slice(0, 14), m.by])).toEqual([["Stroke volume ", "rules"], ["Rate is 75 [An", "check"]]);
    expect(marks[0]!.why).toBe("95 isn't on the page it cites.");
  });
});

describe("fixes from the real check (19 Dec)", () => {
  it("the check writes its reason before its verdict", () => {
    expect(Object.keys(CheckSchema.shape.checks.element.shape)).toEqual(["n", "reason", "verdict"]);
    expect(CHECK_SYSTEM).toMatch(/first give a short reason/);
  });

  it("the citation example is the real first page label, never a fixed one", () => {
    const system = withBook("SYSTEM", { subject: "Physiology", pages: [{ label: "Guyton p. 112", text: "Cardiac output." } as never] });
    expect(system).toContain("For example: [Guyton p. 112].");
    expect(BOOK_RULES).not.toMatch(/Heart p\. 806/);
    expect(withBook("SYSTEM", { subject: "Physiology", pages: [] })).not.toContain("For example");
  });
});
