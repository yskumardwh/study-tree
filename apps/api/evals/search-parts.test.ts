import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mergeParts, splitter } from "./search-parts.ts";

/** R5 follow-up (20 Dec): search each part, the free parts. */
let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

describe("search each part", () => {
  it("takes the parts' pages in turn, best first, without repeats, up to 4", () => {
    expect(mergeParts([["a1", "a2", "a3"], ["b1", "a1", "b2"]])).toEqual(["a1", "b1", "a2", "a3"]);
    expect(mergeParts([["a1", "a2"], ["b1", "b2"], ["c1", "c2"]])).toEqual(["a1", "b1", "c1", "a2"]);
    expect(mergeParts([["a1"], []])).toEqual(["a1"]);
  });

  it("uses a saved split, and won't buy one unless paid", async () => {
    dir = mkdtempSync(join(tmpdir(), "parts-"));
    const file = join(dir, "splits.json");
    writeFileSync(file, JSON.stringify({ "Compare mitosis and meiosis": { queries: ["mitosis", "meiosis"], inputTokens: 1, outputTokens: 1, ms: 5 } }));
    const split = splitter(false, { file });
    expect((await split("Compare mitosis and meiosis")).queries).toEqual(["mitosis", "meiosis"]);
    await expect(split("What is a neuron?")).rejects.toThrow("A Haiku split");
  });
});
