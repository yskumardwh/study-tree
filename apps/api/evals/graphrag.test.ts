import { describe, expect, it } from "vitest";
import { addByMeaning, buildGraph, graphPages, interleave, labelRef, matchIdeas, readGraphQuestions } from "./graphrag.ts";

/** R5 step 3 (20 Dec): the graph side of the GraphRAG test, free and without the book. */
const L = (p: number) => `Introduction to Computer S… p. ${p}`;
const maps = [
  {
    ideas: [{ name: "Unit testing", page: L(470) }, { name: "Test-driven development", page: L(472) }, { name: "Refactoring", page: L(473) }, { name: "Testing", page: L(468) }],
    links: [
      { from: "Test-driven development", type: "needs", to: "Unit testing", page: L(473), verdict: "supported" },
      { from: "Refactoring", type: "is part of", to: "Test-driven development", page: L(473), verdict: "supported" },
      { from: "Unit testing", type: "is a type of", to: "Testing", page: L(469), verdict: "contradicts" },
    ],
  },
  {
    ideas: [{ name: "Software reuse", page: L(481) }, { name: "refactoring", page: L(482) }],
    links: [{ from: "Refactoring", type: "leads to", to: "Software reuse", page: L(484), verdict: "supported" }],
  },
];

describe("GraphRAG test: the graph", () => {
  it("reads page labels: printed pages are PDF pages minus 10", () => {
    expect(labelRef(L(481))).toBe("cs:491");
    expect(labelRef("Heart PDF p. 12")).toBe("cs:12");
    expect(labelRef("[Introduction to Computer S… p. 473]")).toBe("cs:483");
    expect(labelRef("no page")).toBeNull();
  });

  it("joins the maps on shared ideas and keeps only supported links", () => {
    const g = buildGraph(maps);
    expect(g.ideas.get("refactoring")!.refs).toEqual(["cs:483", "cs:492"]);
    expect(g.links).toHaveLength(3);
  });

  it("finds the ideas a question names, longest first, not a name inside another", () => {
    const g = buildGraph(maps);
    expect(matchIdeas("How does refactoring connect test-driven development with software reuse?", g)).toEqual(["test driven development", "software reuse", "refactoring"]);
    expect(matchIdeas("What is unit testing?", g)).toEqual(["unit testing"]);
  });

  it("sends the ideas' pages, then the pages of the links that join them across maps", () => {
    const g = buildGraph(maps);
    // Unit testing → TDD → Refactoring → Software reuse: three links, two maps.
    expect(graphPages(g, ["unit testing", "software reuse"], 10)).toEqual(["cs:480", "cs:491", "cs:483", "cs:482", "cs:494"]);
    expect(graphPages(g, ["unit testing", "software reuse"])).toHaveLength(4);
    // An idea with no path to the other: its own links' pages.
    expect(graphPages(g, ["testing"], 10)).toEqual(["cs:478"]);
  });

  it("takes two lists in turn without repeats", () => {
    expect(interleave(["a", "b", "c"], ["b", "x", "y"])).toEqual(["a", "b", "x", "c"]);
  });

  it("the questions each name a right page for every part", () => {
    const qs = readGraphQuestions();
    expect(qs).toHaveLength(18);
    for (const q of qs) {
      expect(q.groups.length).toBeGreaterThanOrEqual(2);
      for (const r of q.groups.flat()) expect(r).toMatch(/^cs:\d+$/);
    }
  });
});

describe("GraphRAG test: ideas by meaning", () => {
  it("adds the closest ideas when fewer than 2 are found by name, up to 3 in all", () => {
    const v = (...xs: number[]) => Float32Array.from(xs);
    const vectors = new Map([["a", v(1, 0, 0)], ["b", v(0.9, 0.1, 0)], ["c", v(0, 1, 0)], ["d", v(0, 0, 1)]]);
    expect(addByMeaning([], v(1, 0.05, 0), vectors)).toEqual({ ideas: ["a", "b", "c"], byMeaning: ["a", "b", "c"] });
    expect(addByMeaning(["d"], v(1, 0, 0), vectors)).toEqual({ ideas: ["d", "a", "b"], byMeaning: ["a", "b"] });
    expect(addByMeaning(["c", "d"], v(1, 0, 0), vectors)).toEqual({ ideas: ["c", "d"], byMeaning: [] });
  });
});
