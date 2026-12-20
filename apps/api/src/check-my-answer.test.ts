import { describe, expect, it } from "vitest";
import {
  MAX_ANSWER_WORDS, MAX_CLAIMS, PAGES_PER_CALL, checkMyAnswer, groupForCheck, limitWords, numberRule, realQuote,
  type FoundPage, type MyAnswerDeps,
} from "./check-my-answer.ts";
import { FakeProvider } from "./provider.ts";

const page = (n: number, text = `Page ${n} text about the heart.`): FoundPage => ({ label: `Book p. ${n}`, materialId: "m1", pdfPage: n, text });
const UNI = { kind: "university" as const, name: null, numericals: false };

/** Pages for a claim: its own page number from "(pN)", or page 1. Counts how many finds run at once. */
function deps(over: Partial<MyAnswerDeps> = {}) {
  const seen = { finds: 0, running: 0, most: 0, checks: 0, steps: [] as string[] };
  const provider = new FakeProvider();
  const d: MyAnswerDeps = {
    model: {
      splitClaims: (i) => provider.splitClaims(i),
      checkClaims: (i) => (seen.checks++, provider.checkClaims(i)),
      answerShape: (i) => provider.answerShape(i),
    },
    async findPages(claim) {
      seen.finds++;
      seen.running++;
      seen.most = Math.max(seen.most, seen.running);
      await new Promise((r) => setTimeout(r, 20));
      seen.running--;
      const n = Number(/\(p(\d+)\)/.exec(claim)?.[1] ?? 1);
      return [page(n)];
    },
    onStep: (s) => seen.steps.push(s),
    ...over,
  };
  return { d, seen };
}

describe("R2 check my answer: the graph", () => {
  it("marks each claim supported, contradicts or not in the book, with its page, and gives shape feedback", async () => {
    const { d, seen } = deps();
    const answer = "The heart has four chambers (p3). The left side pumps to the lungs (p4) [contradicts]. Hearts glow in the dark (p5) [outside].";
    const r = await checkMyAnswer(d, { question: "Describe the heart.", answer, exam: UNI });
    expect(r.status).toBe("done");
    expect(r.claims.map((c) => c.verdict)).toEqual(["supported", "contradicts", "not in book"]);
    expect(r.claims[0]).toMatchObject({ n: 1, quote: "The heart has four chambers (p3).", page: { label: "Book p. 3", pdfPage: 3 }, bookWords: "Fake book words." });
    expect(r.claims[2]).toMatchObject({ page: null, bookWords: "" });
    // Read again: the pages behind the red and grey claims, not the green one.
    expect(r.readAgain.map((p) => p.pdfPage)).toEqual([4, 5]);
    expect(r.shape[0]).toContain("university");
    expect(seen.steps[0]).toBe("Found 3 points in your answer");
    expect(seen.steps).toContain("Finding your points in the book… 3 of 3");
  });

  it("finds pages for the claims in parallel, then checks them in groups of 3, counting as each group finishes", async () => {
    const { d, seen } = deps();
    await checkMyAnswer(d, { question: "q", answer: "One fact (p1). Two fact (p2). Three fact (p3). Four fact (p4).", exam: UNI });
    expect(seen.finds).toBe(4);
    expect(seen.most).toBeGreaterThan(1);
    expect(seen.checks).toBe(2);
    expect(seen.steps).toContain("Checking your points against the pages… 0 of 4");
    expect(seen.steps).toContain("Checking your points against the pages… 4 of 4");
  });

  it("an answer with no facts in it: no search, no check", async () => {
    const { d, seen } = deps();
    const r = await checkMyAnswer(d, { question: "q", answer: "# Heading\n\n123 456", exam: UNI });
    expect(r).toMatchObject({ status: "no claims", claims: [], unchecked: 0 });
    expect(seen.finds + seen.checks).toBe(0);
  });

  it("books that don't cover the question: every claim not in the book, no check call", async () => {
    const { d, seen } = deps({ findPages: async () => [] });
    const r = await checkMyAnswer(d, { question: "q", answer: "Cricket uses eleven players. A bowler bowls six balls.", exam: UNI });
    expect(r.status).toBe("not covered");
    expect(r.claims.every((c) => c.verdict === "not in book" && c.reason === "No page of your books is about this.")).toBe(true);
    expect(seen.checks).toBe(0);
  });

  it("the number rule: a 'supported' claim whose number is on none of its pages becomes 'not in book'", async () => {
    const { d } = deps({ findPages: async () => [page(1, "The heart beats about 70 times a minute at rest.")] });
    const r = await checkMyAnswer(d, { question: "q", answer: "The heart beats 72 times a minute. The heart beats 70 times a minute.", exam: UNI });
    expect(r.claims[0]).toMatchObject({ verdict: "not in book", rule: "the number 72 is not on the pages", page: null });
    expect(r.claims[1]).toMatchObject({ verdict: "supported" });
    expect(numberRule("about 70", "contradicts", [])).toEqual({ verdict: "contradicts" });
  });

  it("checks at most 25 claims and says how many were left", async () => {
    const { d } = deps();
    const answer = Array.from({ length: 30 }, (_, i) => `Fact number ${i + 1} is here.`).join(" ");
    const r = await checkMyAnswer(d, { question: "q", answer, exam: UNI });
    expect(r.claims).toHaveLength(MAX_CLAIMS);
    expect(r.unchecked).toBe(5);
  });

  it("a failed model call fails the check with the plain message", async () => {
    const { d } = deps();
    await expect(checkMyAnswer(d, { question: "q", answer: "A fact. [split-fails]", exam: UNI })).rejects.toThrow("Couldn't check your answer just now");
  });
});

describe("R2 check my answer: small pieces", () => {
  it("keeps a quote only if the answer really has it", () => {
    expect(realQuote("The  Heart has four\nchambers.", "the heart has four chambers")).toBe("the heart has four chambers");
    expect(realQuote("The heart has four chambers.", "The heart has two chambers")).toBe("");
  });

  it("cuts a long answer to the word limit", () => {
    expect(limitWords("a b c")).toBe("a b c");
    expect(limitWords(Array(MAX_ANSWER_WORDS + 10).fill("w").join(" ")).split(" ")).toHaveLength(MAX_ANSWER_WORDS + 1);
  });

  it("groups claims: at most 3 a call and 12 pages a call; a claim with no pages isn't sent", () => {
    const claims = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, pages: [page(i * 2 + 1), page(i * 2 + 2)] }));
    claims.push({ n: 11, pages: [page(1), page(2)] }, { n: 12, pages: [] });
    const groups = groupForCheck(claims);
    expect(groups.every((g) => g.pages.length <= PAGES_PER_CALL && g.claims.length <= 3)).toBe(true);
    expect(groups.flatMap((g) => g.claims).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(groups).toHaveLength(4);
    // With room for more claims, pages stay the limit: 7 claims of 2 pages each fit 6 to a call.
    expect(groupForCheck(claims.slice(0, 7), 25).map((g) => g.claims.length)).toEqual([6, 1]);
  });
});
