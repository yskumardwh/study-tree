import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document } from "@langchain/core/documents";
import { describe, expect, it } from "vitest";
import { FileCache, VoyageRerankCompressor } from "./langchain-retrievers.ts";

/** R3: the two adapters LangChain needs, with no network. */
describe("R3 LangChain adapters", () => {
  it("the rerank compressor sends the pool's texts and keeps the reranker's top 4, in its order", async () => {
    const seen: string[][] = [];
    const reranker = {
      model: "fake",
      async rerank(_q: string, texts: string[]) {
        seen.push(texts);
        return { order: texts.map((_, i) => ({ index: texts.length - 1 - i, score: 1 })), tokens: 0 };
      },
    };
    const docs = Array.from({ length: 25 }, (_, i) => new Document({ pageContent: `page ${i}`, metadata: { ref: `b:${i}` } }));
    const out = await new VoyageRerankCompressor(reranker).compressDocuments(docs, "q");
    expect(seen[0]).toHaveLength(20);
    expect(out.map((d) => d.metadata.ref)).toEqual(["b:19", "b:18", "b:17", "b:16"]);
  });

  it("the model cache keeps a reply in its file, and a new cache on the same file finds it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-cache-"));
    try {
      const file = join(dir, "c.json");
      await new FileCache(file).update("prompt", "model", [{ text: "three rewrites" }]);
      const hit = await new FileCache(file).lookup("prompt", "model");
      expect(hit?.[0]?.text).toBe("three rewrites");
      expect(await new FileCache(file).lookup("prompt", "other model")).toBeNull();
      await new FileCache(file).update("empty", "model", [{ text: "  " }]);
      expect(await new FileCache(file).lookup("empty", "model")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
