import { describe, expect, it } from "vitest";
import { linkPages, linkSentence, type MapLink } from "../src/subject-map.ts";
import { plant } from "./map-links.ts";

const link = (from: string, type: MapLink["type"], to: string): MapLink => ({ from, type, to, bookWords: "", page: "p1", verdict: "supported", reason: "" });

describe("R5 planted links", () => {
  it("reverses all but contrasts, swaps the type, and pairs unlinked ideas", () => {
    const cases = plant("C03", [link("Unit testing", "is a type of", "Testing"), link("White box", "contrasts with", "Black box")], ["Unit testing", "Testing", "White box", "Black box"]);
    const by = (k: string) => cases.filter((c) => c.kind === k).map((c) => linkSentence(c));
    expect(by("correct")).toEqual(["Unit testing is a type of testing.", "White box contrasts with black box."]);
    expect(by("reversed")).toEqual(["Testing is a type of unit testing."]);
    expect(by("wrong type")).toEqual(["Unit testing contrasts with testing.", "White box is a type of black box."]);
    expect(by("unrelated")).toHaveLength(2);
    for (const c of cases.filter((x) => x.kind === "unrelated")) {
      expect([`${c.from}|${c.to}`]).not.toContain("Unit testing|Testing");
      expect(c.type).toBe("causes");
    }
  });

  it("checks a link against its ideas' pages first, then the best-matching pages, at most three", () => {
    const pages = ["a", "b", "c", "d"].map((x, i) => ({ label: `p${i + 1}`, materialId: "cs", pdfPage: i + 1, text: x === "d" ? "unit testing and testing" : x }));
    const ideas = [{ name: "Unit testing", meaning: "", page: "p2", aka: [] }, { name: "Testing", meaning: "", page: "p3", aka: [] }];
    expect(linkPages(link("Unit testing", "is a type of", "Testing"), ideas, pages).map((p) => p.label)).toEqual(["p2", "p3", "p4"]);
  });
});
