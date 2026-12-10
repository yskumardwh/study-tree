import { describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { FakeProvider, createProvider } from "./provider.ts";

describe("GET /api/health", () => {
  it("reports ok and the fake provider", async () => {
    const app = buildApp(new FakeProvider());
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, provider: "fake", model: null });
  });
});

describe("FakeProvider", () => {
  it("streams a fixed answer word by word", async () => {
    const provider = new FakeProvider();
    const chunks: string[] = [];
    for await (const chunk of provider.streamAnswer({ system: "", turns: [{ role: "user", content: "hi" }] })) {
      chunks.push(chunk);
    }
    expect(chunks.join("")).toBe("Fake answer to: hi");
    expect(chunks.length).toBeGreaterThan(1);
  });
});

describe("createProvider", () => {
  it("defaults to fake", () => {
    expect(createProvider({}).name).toBe("fake");
  });
  it("rejects an unknown provider", () => {
    expect(() => createProvider({ PROVIDER: "other" })).toThrow(/Unknown PROVIDER/);
  });
});
