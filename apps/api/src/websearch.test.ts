import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { FakeProvider, SEARCH_OFF_MESSAGE, type ChatContext } from "./provider.ts";
import { Store } from "./store.ts";

// Web search (13 Dec). The fake AI: "[search]" searches once and cites two made-up pages; "[search-many]" tries 5;
// "[search-account-off]" fails like an account with web search turned off; "[saw-about]" says if About you was sent.

let db: Db;
let store: Store;
beforeEach(async () => {
  db = await openDb("memory");
  store = new Store(db);
});
afterEach(async () => {
  await db.close();
});

class Recording extends FakeProvider {
  seen: ChatContext[] = [];
  override async *streamAnswer(context: ChatContext, signal: AbortSignal) {
    this.seen.push(context);
    return yield* super.streamAnswer(context, signal);
  }
}

async function ask(app: FastifyInstance, threadId: string, content: string) {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } });
  const events = res.body.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)));
  return { events, done: events.find((e) => e.type === "done"), error: events.find((e) => e.type === "error") };
}

async function chat(app: FastifyInstance, webSearch: boolean) {
  const { conversation, mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
  if (webSearch) {
    const res = await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { webSearch: true } });
    expect(res.json().conversation.webSearch).toBe(true);
  }
  return { id: conversation.id as string, thread: mainThread.id as string };
}

describe("web search", () => {
  it("is off by default: no search tool is sent, and nothing about search is recorded", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store });
    const c = await chat(app, false);
    const { done } = await ask(app, c.thread, "what's new? [search]");
    expect(provider.seen[0]!.webSearch).toBeUndefined();
    expect(done.message.content).toContain("[search off]");
    expect(done.message.contextInfo.search).toBeUndefined();
    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json();
    expect(detail.conversation.webSearch).toBe(false);
  });

  it("when on: up to 3 searches, a search event while it works, sources and queries kept with the answer", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store });
    const c = await chat(app, true);
    const { events, done } = await ask(app, c.thread, "latest version? [search]");
    expect(provider.seen[0]!.webSearch).toEqual({ max: 3 });
    expect(events.filter((e) => e.type === "search").map((e) => e.query)).toEqual(["", "fake search 1"]);
    expect(done.message.content).toContain("[1]");
    expect(done.message.contextInfo.search).toEqual({
      queries: ["fake search 1"],
      sources: [
        { url: "https://example.com/fake-source-one", title: "Fake source one" },
        { url: "https://example.org/fake-source-two", title: "Fake source two" },
      ],
    });
    // Only 3 run, however many Claude wants.
    const many = await ask(app, c.thread, "everything [search-many]");
    expect(many.done.message.contextInfo.search.queries).toHaveLength(3);
  });

  it("counts searches in the chat's usage", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const c = await chat(app, true);
    await ask(app, c.thread, "one [search]");
    await ask(app, c.thread, "three [search-many]");
    await ask(app, c.thread, "none");
    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json();
    expect(detail.usage.reduce((n: number, u: { searches?: number }) => n + (u.searches ?? 0), 0)).toBe(4);
  });

  it("leaves About you out while search is on, and says so", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    await store.setBackground("I work at a bank in Pune.");
    const off = await chat(app, false);
    const a = await ask(app, off.thread, "hi [saw-about]");
    expect(a.done.message.content).toContain("[about sent]");
    expect(a.done.message.contextInfo.aboutYou).toBe(true);
    const on = await chat(app, true);
    const b = await ask(app, on.thread, "hi [saw-about]");
    expect(b.done.message.content).toContain("[about not sent]");
    expect(b.done.message.contextInfo.aboutYou).toBe(false);
  });

  it("side chats follow their chat's switch", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store });
    const c = await chat(app, true);
    const first = await ask(app, c.thread, "Explain caching");
    const answer = first.done.message;
    const branch = (await app.inject({
      method: "POST", url: `/api/threads/${c.thread}/branches`, payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" },
    })).json().thread.id as string;
    const side = await ask(app, branch, "more? [search]");
    expect(side.done.message.contextInfo.search.queries).toEqual(["fake search 1"]);
  });

  it("an account with web search turned off gets a clear message", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const c = await chat(app, true);
    const { error } = await ask(app, c.thread, "news [search-account-off]");
    expect(error.error).toBe(SEARCH_OFF_MESSAGE);
  });
});
