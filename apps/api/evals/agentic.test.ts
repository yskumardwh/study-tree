import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeToolCallingModel } from "langchain";
import { describe, expect, it } from "vitest";
import type { Question } from "../src/retrieval/common.ts";
import { agenticLab } from "./agentic.ts";

/** R4: the agent's wiring, with LangChain's fake model and a fake bench: no network, nothing bought. */
const searched: { book: string; q: string }[] = [];
const bench = {
  set: { books: { anatomy: { title: "Anatomy" }, biology: { title: "Biology" } } },
  lab: {
    pages: {
      anatomy: [{ ref: "anatomy:10", text: "Cardiac muscle contracts…" }, { ref: "anatomy:40", text: "Skeletal muscle contracts…" }],
      biology: [{ ref: "biology:5", text: "Cells…" }],
    },
  },
  async find(q: Question) {
    searched.push({ book: q.book, q: q.q });
    return { refs: q.q.includes("cardiac") ? ["anatomy:10"] : ["anatomy:40"], weak: false };
  },
} as unknown as Parameters<typeof agenticLab>[0];

const question = { id: "a29", book: "anatomy", kind: "Two places", q: "Compare cardiac and skeletal muscle", groups: [] } as Question;

describe("R4 agent", () => {
  it("runs the tools the model calls, gathers their pages in order, and saves the run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r4-"));
    try {
      searched.length = 0;
      const model = new FakeToolCallingModel({
        toolCalls: [
          [
            { name: "search_anatomy", args: { query: "cardiac muscle contraction" }, id: "1" },
            { name: "search_anatomy", args: { query: "skeletal muscle contraction" }, id: "2" },
          ],
          [],
        ],
      });
      const lab = agenticLab(bench, false, { model, runsFile: join(dir, "runs.json") });
      const run = await lab.find(question, "r4-agent");
      expect(searched.map((s) => s.book)).toEqual(["anatomy", "anatomy"]);
      expect(run.refs).toEqual(["anatomy:10", "anatomy:40"]);
      expect(run.books).toEqual(["anatomy"]);
      expect(run.weak).toBe(false);
      // Saved: a second lab on the same file answers without the model or the search.
      searched.length = 0;
      const again = await agenticLab(bench, false, { runsFile: join(dir, "runs.json") }).find(question, "r4-agent");
      expect(again.refs).toEqual(run.refs);
      expect(searched).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an agent that searches nothing marks the question weak", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r4-"));
    try {
      const lab = agenticLab(bench, false, { model: new FakeToolCallingModel({ toolCalls: [[]] }), runsFile: join(dir, "runs.json") });
      const run = await lab.find({ ...question, id: "n02", q: "State Ohm's law" }, "r4-agent");
      expect(run).toMatchObject({ refs: [], weak: true, books: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("without a saved run and without --yes, routing asks to be bought", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r4-"));
    try {
      await expect(agenticLab(bench, false, { runsFile: join(dir, "runs.json") }).find(question, "r4-filter")).rejects.toThrow(/Haiku routing/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
