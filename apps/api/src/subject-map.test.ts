import { describe, expect, it } from "vitest";
import type { FoundPage } from "./check-my-answer.ts";
import { buildTopicMap, cardQuestion, cosine, linkSentence, type MapDeps, type TopicMapOut } from "./subject-map.ts";

/** R5: the topic-map pipeline with stand-in models: no network. */
const pages: FoundPage[] = [
  { label: "CS p. 470", materialId: "cs", pdfPage: 480, text: "Unit testing is a type of software testing. Finding defects early reduces the cost of fixing them." },
  { label: "CS p. 471", materialId: "cs", pdfPage: 481, text: "Regression testing reruns earlier tests after a change." },
];

const out: TopicMapOut = {
  ideas: [
    { name: "Unit testing", meaning: "Testing one small part.", page: "CS p. 470" },
    { name: "Software testing", meaning: "Checking software works.", page: "CS p. 470" },
    { name: "Early defect finding", meaning: "Finding bugs early.", page: "CS p. 470" },
    { name: "Cost of fixing", meaning: "What a fix costs.", page: "CS p. 470" },
    { name: "Unit testing", meaning: "a repeat", page: "CS p. 470" },
  ],
  links: [
    // Labels sometimes come back in the square brackets the pages were shown in.
    { from: "Unit testing", type: "is a type of", to: "Software testing", book_words: "Unit testing is a type of software testing.", page: "[CS p. 470]" },
    { from: "Early defect finding", type: "decreases", to: "Cost of fixing", book_words: "Finding defects early reduces the cost of fixing them.", page: "CS p. 470" },
    { from: "Unit testing", type: "needs", to: "Mocking", book_words: "Unit testing is a type of software testing.", page: "CS p. 470" },
    { from: "Software testing", type: "causes", to: "Unit testing", book_words: "Testing causes units.", page: "CS p. 470" },
    { from: "Cost of fixing", type: "increases", to: "Early defect finding", book_words: "Finding defects early reduces the cost of fixing them.", page: "CS p. 470" },
  ],
};

function deps(over: Partial<MapDeps> = {}): MapDeps & { checked: string[] } {
  const checked: string[] = [];
  return {
    checked,
    async extract() {
      return { ...out, inputTokens: 100, outputTokens: 50 };
    },
    async checkClaims({ content }) {
      checked.push(content);
      const lines = [...content.matchAll(/^(\d+)\. (.+)$/gm)];
      return {
        checks: lines.map(([, n, claim]) => ({
          n: Number(n),
          reason: "the page says so",
          // The reversed one ("Cost of fixing increases …") is a contradiction, as the real check should find.
          verdict: claim!.startsWith("Cost of fixing") ? ("contradicts" as const) : ("supported" as const),
          page: "CS p. 470",
          book_words: "",
        })),
        inputTokens: 10,
        outputTokens: 5,
      };
    },
    ...over,
  };
}

describe("R5 topic map", () => {
  it("keeps the ideas once, drops links with unknown ideas or book words not on the page, and checks the rest", async () => {
    const d = deps();
    const map = await buildTopicMap(d, { topic: "Software testing", pages });
    expect(map.ideas.map((i) => i.name)).toEqual(["Unit testing", "Software testing", "Early defect finding", "Cost of fixing"]);
    const kept = map.links.filter((l) => !l.dropped).map((l) => linkSentence(l));
    expect(kept).toEqual(["Unit testing is a type of software testing.", "Early defect finding decreases cost of fixing."]);
    const why = Object.fromEntries(map.links.filter((l) => l.dropped).map((l) => [`${l.from}>${l.to}`, l.dropped]));
    expect(why["Unit testing>Mocking"]).toMatch(/isn't in the list/);
    expect(why["Software testing>Unit testing"]).toMatch(/aren't on its page/);
    expect(why["Cost of fixing>Early defect finding"]).toBe("the check says contradicts");
    // Three links reached the check (the two kept and the reversed one), in one group of three.
    expect(d.checked).toHaveLength(1);
    expect(map.usage).toEqual({ inputTokens: 100, outputTokens: 50, checkInputTokens: 10, checkOutputTokens: 5 });
    expect(map.merged).toEqual([]);
  });

  it("merges a new idea into one the subject already has, and its links follow", async () => {
    const same = new Float32Array([1, 0]);
    const other = new Float32Array([0, 1]);
    const d = deps({
      existing: [{ name: "Testing", meaning: "Checking software works.", page: "CS p. 460", aka: [] }],
      // Order: existing ideas first, then the new ones; "Software testing" is the same as "Testing".
      async embed(texts) {
        return texts.map((t) => (t.startsWith("Testing") || t.startsWith("Software testing") ? same : other));
      },
    });
    const map = await buildTopicMap(d, { topic: "Software testing", pages });
    expect(map.merged).toEqual([{ name: "Software testing", into: "Testing" }]);
    expect(map.ideas.map((i) => i.name)).not.toContain("Software testing");
    expect(map.links.find((l) => l.from === "Unit testing" && !l.dropped)?.to).toBe("Testing");
  });

  it("cards and sentences read as plain questions and statements", () => {
    expect(cardQuestion({ from: "Early defect finding", type: "decreases", to: "Cost of fixing" })).toBe("How does early defect finding affect cost of fixing?");
    expect(cardQuestion({ from: "Mitosis", type: "contrasts with", to: "Meiosis" })).toBe("How does mitosis differ from meiosis?");
    expect(cardQuestion({ from: "DNA", type: "is part of", to: "Chromosome" })).toBe("What is DNA a part of?");
    expect(linkSentence({ from: "Unit testing", type: "is a type of", to: "Software testing" })).toBe("Unit testing is a type of software testing.");
    expect(cosine(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBeCloseTo(1);
  });
});
