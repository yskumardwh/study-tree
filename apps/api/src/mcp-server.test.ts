import { rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { createStudyTreeMcp, pick, type ApiCall } from "./mcp-server.ts";
import { FakeProvider } from "./provider.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "./searchFixture.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * R6 step 6 (20 Dec 2026): the MCP server, called by a real MCP client over an in-memory link. Its API calls go to
 * the app itself (app.inject) with the fake provider: no network, nothing bought.
 */

let db: Db;
let library: Library;
let app: ReturnType<typeof buildApp>;
let client: Client;

const api: ApiCall = async (path, schema, body) => {
  const res = await app.inject(body === undefined ? { method: "GET", url: path } : { method: "POST", url: path, payload: body as Record<string, unknown> });
  if (res.statusCode >= 400) throw new Error((res.json() as { error?: string }).error ?? `HTTP ${res.statusCode}`);
  return schema.parse(res.json());
};

beforeEach(async () => {
  db = await openDb("memory");
  library = new Library(db, materialDirFrom({}, "memory"));
  app = buildApp({ provider: new FakeProvider(), store: new Store(db), library });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createStudyTreeMcp(api).connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
});
afterEach(async () => {
  await client.close();
  await library.idle();
  await app.close();
  await db.close();
  rmSync(library.dir, { recursive: true, force: true });
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: (r.content as { type: string; text: string }[]).map((c) => c.text).join("\n"), error: Boolean(r.isError) };
};

/** A subject with the fixture heart book and two syllabus topics linked to its pages. */
async function subject(): Promise<{ id: string; topicId: string }> {
  const s = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Physiology", examKind: "university" } })).json().subject;
  const added = await app.inject({
    method: "POST", url: `/api/subjects/${s.id}/materials?file=Heart.pdf&name=Heart`,
    headers: { "content-type": "application/pdf" }, payload: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]),
  });
  await library.settled(added.json().material.id);
  await app.inject({ method: "POST", url: `/api/subjects/${s.id}/syllabus`, payload: { text: "Unit 1 The heart\nThe conduction system\nCardiac output" } });
  const linked = (await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` })).json().subject;
  return { id: s.id, topicId: linked.topics[0].id };
}

describe("R6 MCP server", () => {
  it("offers six read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["make_cards", "my_plan", "my_subjects", "my_weak_topics", "search_my_books", "show_map"]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it("lists subjects, searches the books, and says when a name matches nothing", async () => {
    await subject();
    const subjects = await call("my_subjects");
    expect(subjects.text).toContain("Physiology: 1 book (Heart)");
    expect(subjects.text).toContain("  - The conduction system (not started)");
    const found = await call("search_my_books", { subject: "physio", query: "sinoatrial node" });
    expect(found.error).toBe(false);
    expect(found.text).toMatch(/^1\. Heart, /);
    expect(found.text).toContain("**");
    const wrong = await call("search_my_books", { subject: "Chemistry", query: "atoms" });
    expect(wrong).toEqual({ error: true, text: 'No subject called "Chemistry". There are: Physiology.' });
  });

  it("gives weak topics, the plan, the map and card material", async () => {
    const { id, topicId } = await subject();
    await db.query("UPDATE syllabus_topics SET status = 'taught' WHERE id = $1", [topicId]);
    const weak = await call("my_weak_topics", { subject: "Physiology" });
    expect(weak.text).toContain("- The conduction system (taught): taught but not yet checked");
    expect(weak.text).toContain("Not started: 1 of 2 topics (Cardiac output).");

    expect((await call("my_plan", { subject: "Physiology" })).text).toContain("has no saved plan");
    await app.inject({ method: "PUT", url: "/api/coach", payload: { on: true } });
    const exam = new Date(Date.now() + 9 * 86_400_000);
    const examDate = `${exam.getFullYear()}-${String(exam.getMonth() + 1).padStart(2, "0")}-${String(exam.getDate()).padStart(2, "0")}`;
    const turn = (await app.inject({ method: "POST", url: `/api/subjects/${id}/plan`, payload: { examDate, minutesPerDay: 60, daysOff: [] } })).json();
    await app.inject({ method: "POST", url: `/api/coach/runs/${turn.runId}`, payload: { approve: true } });
    const plan = await call("my_plan", { subject: "Physiology" });
    expect(plan.text).toContain(`exam on ${examDate}, 60 minutes a day`);
    // The weak topic (taught, not checked) is revised first; then the new one.
    expect(plan.text).toContain("(today): revise The conduction system (10 min); learn Cardiac output (40 min)");

    expect((await call("show_map", { subject: "Physiology", topic: "conduction" })).text).toContain("has no map yet");
    await app.inject({ method: "PUT", url: "/api/subject-map", payload: { on: true } });
    await app.inject({ method: "POST", url: `/api/topics/${topicId}/map` });
    const map = await call("show_map", { subject: "Physiology", topic: "conduction" });
    expect(map.text).toMatch(/^The conduction system: \d+ ideas\./);

    const cards = await call("make_cards", { subject: "Physiology", topic: "The conduction system" });
    expect(cards.text).toContain("Physiology, The conduction system.");
    expect(cards.text).toMatch(/--- Heart .*p\. \d+ ---/);
  });

  it("picks one name, or says which ones match", () => {
    const names = ["Cardiac cycle", "Cardiac output", "Blood pressure"];
    expect(pick(names, (x) => x, "blood", "topic")).toBe("Blood pressure");
    expect(pick(names, (x) => x, "cardiac cycle", "topic")).toBe("Cardiac cycle");
    expect(() => pick(names, (x) => x, "cardiac", "topic")).toThrow('More than one topic matches "cardiac": Cardiac cycle; Cardiac output.');
  });
});
