import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { checkExact } from "./notecheck.ts";
import { FakeProvider, type DeeperNote } from "./provider.ts";
import { Store } from "./store.ts";

let db: Db;
let store: Store;
beforeEach(async () => {
  db = await openDb("memory");
  store = new Store(db);
});
afterEach(async () => {
  await db.close();
});

/** Remembers what the deeper side chats were, for each call. */
class SeeingProvider extends FakeProvider {
  deeper: (DeeperNote[] | undefined)[] = [];
  override async keyPoints(input: Parameters<FakeProvider["keyPoints"]>[0]) {
    this.deeper.push(input.deeper);
    return super.keyPoints(input);
  }
  override async bringBackDraft(input: Parameters<FakeProvider["bringBackDraft"]>[0]) {
    this.deeper.push(input.deeper);
    return super.bringBackDraft(input);
  }
}

async function mainChat(app: ReturnType<typeof buildApp>, question = "what is RAG?") {
  const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
  await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: question } });
  return mainThread.id as string;
}

/** A side chat on the last answer in `parent`, with one question asked in it. */
async function sideChat(app: ReturnType<typeof buildApp>, parent: string, question: string) {
  const on = (await store.listMessages(parent)).at(-1)!;
  const thread = (await app.inject({
    method: "POST", url: `/api/threads/${parent}/branches`, payload: { messageId: on.id, start: 0, end: 4, quote: on.content.slice(0, 4) },
  })).json().thread;
  await app.inject({ method: "POST", url: `/api/threads/${thread.id}/messages`, payload: { content: question } });
  return thread.id as string;
}

describe("Exact check (notes, 13 Dec)", () => {
  it("keeps values found word for word, ignoring case, spacing, quotes, dashes and markdown", () => {
    const source = "Use **Contextual   Retrieval** with “top‑k = 5”; the rule is F = m·a.";
    const r = checkExact(["contextual retrieval", '"top-k = 5"', "F = m·a", "F = ma", "Dewey 2.0", "contextual retrieval"], source);
    expect(r.kept).toEqual(["contextual retrieval", '"top-k = 5"', "F = m·a"]);
    expect(r.notFound).toEqual(["F = ma", "Dewey 2.0"]);
  });
});

describe("What I learned as a note (13 Dec)", () => {
  it("saves Gist, Key points, Exact and Still open; a made-up exact value is left out and shown as not found", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const main = await mainChat(app);
    const side = await sideChat(app, main, "explain it [exact-miss]");
    const res = await app.inject({ method: "POST", url: `/api/threads/${side}/key-points` });
    expect(res.statusCode).toBe(200);
    const kp = res.json().keyPoints;
    expect(kp.gist).toContain("Fake gist");
    expect(kp.points.length).toBeGreaterThanOrEqual(3);
    expect(kp.exact).toHaveLength(1); // the highlighted words: found in the chat
    expect(kp.notFound).toEqual(["Made-up value 42"]);
    expect(kp.open).toEqual(["Fake open question?"]);
    expect(kp.from).toEqual([]);
    // Saved, and shown again when the side chat is opened.
    const detail = (await app.inject({ method: "GET", url: `/api/threads/${side}` })).json();
    expect(detail.keyPoints).toMatchObject({ gist: kp.gist, exact: kp.exact, notFound: kp.notFound });
  });

  it("key points made before notes still load, with empty headings", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const main = await mainChat(app);
    const side = await sideChat(app, main, "why?");
    const last = (await store.listMessages(side)).at(-1)!;
    await db.query("INSERT INTO key_points (thread_id, points, from_message_id) VALUES ($1, $2, $3)", [side, JSON.stringify(["old point"]), last.id]);
    const kp = (await app.inject({ method: "GET", url: `/api/threads/${side}` })).json().keyPoints;
    expect(kp).toMatchObject({ gist: null, points: ["old point"], exact: [], open: [], notFound: [], from: [] });
    const rev = (await app.inject({ method: "GET", url: "/api/revision" })).json();
    expect(rev.items.find((i: { thread: { id: string } }) => i.thread.id === side).keyPoints.gist).toBeNull();
  });
});

describe("learning flows up (13 Dec)", () => {
  it("What I learned and the bring-back draft include what a deeper side chat taught, one level down only", async () => {
    const provider = new SeeingProvider();
    const app = buildApp({ provider, store });
    const main = await mainChat(app);
    const level1 = await sideChat(app, main, "what is compaction?");
    const level2 = await sideChat(app, level1, "how does note-making relate?");
    const level3 = await sideChat(app, level2, "go even deeper");

    // Level 2's lesson is brought back into level 1, and level 3 has its own note (it is two levels down from level 1).
    await app.inject({ method: "PUT", url: `/api/threads/${level2}/bring-back`, payload: { body: "Compaction is note-making: keep exact values." } });
    await app.inject({ method: "POST", url: `/api/threads/${level3}/key-points` });

    const made = (await app.inject({ method: "POST", url: `/api/threads/${level1}/key-points` })).json().keyPoints;
    const seen = provider.deeper.at(-1)!;
    expect(seen).toHaveLength(1);
    expect(seen[0]!.threadId).toBe(level2);
    expect(seen[0]!.text).toContain("Compaction is note-making: keep exact values.");
    expect(made.from).toEqual([{ threadId: level2, title: expect.any(String) }]);
    expect(made.points.some((p: string) => p.startsWith("From deeper:"))).toBe(true);

    // Level 2 now gets its own note too: level 1 sees both, as one entry.
    await app.inject({ method: "POST", url: `/api/threads/${level2}/key-points` });
    await app.inject({ method: "POST", url: `/api/threads/${level1}/key-points` });
    const both = provider.deeper.at(-1)!;
    expect(both).toHaveLength(1);
    expect(both[0]!.text).toContain("Brought back");
    expect(both[0]!.text).toContain("Its notes:");

    // The draft for bringing level 1 back to the main chat sees level 2 as well.
    const draft = (await app.inject({ method: "POST", url: `/api/threads/${level1}/bring-back/draft` })).json().draft;
    expect(draft).toContain("Deeper:");
    expect(provider.deeper.at(-1)!.map((d) => d.threadId)).toEqual([level2]);
  });

  it("an exact value from a deeper side chat passes the check", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const main = await mainChat(app);
    const level1 = await sideChat(app, main, "what is compaction?");
    const level2 = await sideChat(app, level1, "and notes?");
    await app.inject({ method: "PUT", url: `/api/threads/${level2}/bring-back`, payload: { body: "Keep the token budget at 8,000." } });
    class ExactFromDeeper extends FakeProvider {
      override async keyPoints(input: Parameters<FakeProvider["keyPoints"]>[0]) {
        return { ...(await super.keyPoints(input)), exact: ["8,000", "9,999"] };
      }
    }
    const app2 = buildApp({ provider: new ExactFromDeeper(), store });
    const kp = (await app2.inject({ method: "POST", url: `/api/threads/${level1}/key-points` })).json().keyPoints;
    expect(kp.exact).toEqual(["8,000"]);
    expect(kp.notFound).toEqual(["9,999"]);
  });

  it("a side chat with nothing deeper is sent no deeper notes", async () => {
    const provider = new SeeingProvider();
    const app = buildApp({ provider, store });
    const main = await mainChat(app);
    const side = await sideChat(app, main, "why?");
    await app.inject({ method: "POST", url: `/api/threads/${side}/key-points` });
    expect(provider.deeper.at(-1)).toBeUndefined();
  });
});
