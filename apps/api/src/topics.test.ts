import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { FakeProvider } from "./provider.ts";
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

async function chat(app: ReturnType<typeof buildApp>, question: string, name = true) {
  const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
  await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: question } });
  if (name) await app.inject({ method: "POST", url: `/api/conversations/${conversation.id}/name` });
  return { id: conversation.id as string, mainThread };
}

describe("topics dashboard (13 Dec)", () => {
  it("a new chat gets its topic from the naming call, reusing a topic you already have", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const a = await chat(app, "what is RAG [topic:RAG]");
    expect(await store.conversation(a.id)).toMatchObject({ topic: "RAG", topicSource: "ai" });
    const b = await chat(app, "how does RAG retrieval rank chunks");
    expect((await store.conversation(b.id))!.topic).toBe("RAG"); // reused, not "How"
  });

  it("a topic you set is yours: Claude never changes it, and empty clears it", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const a = await chat(app, "what is a VPC", false);
    const set = await app.inject({ method: "PATCH", url: `/api/conversations/${a.id}`, payload: { topic: "AWS networking" } });
    expect(set.json().conversation).toMatchObject({ topic: "AWS networking", topicSource: "user" });
    await app.inject({ method: "POST", url: `/api/conversations/${a.id}/name` });
    expect((await store.conversation(a.id))!.topic).toBe("AWS networking");
    const cleared = await app.inject({ method: "PATCH", url: `/api/conversations/${a.id}`, payload: { topic: "" } });
    expect(cleared.json().conversation).toMatchObject({ topic: null, topicSource: "user" });
  });

  it("renaming a topic changes chats and side chats; a name in use merges the two", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const a = await chat(app, "embeddings basics [topic:Embeddings]");
    const b = await chat(app, "vector stores [topic:Vector embeddings]");
    const [, ans] = await store.listMessages(a.mainThread.id);
    const branch = await store.createBranch(a.mainThread, { messageId: ans!.id, start: 0, end: 4, quote: "Fake" });
    await store.setTopic(branch.id, "Embeddings");
    const res = await app.inject({ method: "POST", url: "/api/topics/rename", payload: { from: "Embeddings", to: "Vector embeddings" } });
    expect(res.json().changed).toBe(2);
    expect((await store.conversation(a.id))!.topic).toBe("Vector embeddings");
    expect((await store.conversation(b.id))!.topic).toBe("Vector embeddings");
    expect((await store.getThread(branch.id))!.topic).toBe("Vector embeddings");
    expect(await store.allTopics()).toEqual(["Vector embeddings"]);
    expect((await app.inject({ method: "POST", url: "/api/topics/rename", payload: { from: "x", to: " " } })).statusCode).toBe(400);
  });

  it("a chat you renamed still gets a topic after an answer; your name stays and is the hint", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { conversation, mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { title: "Networking for my exam" } });
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is a subnet" } });
    const res = (await app.inject({ method: "POST", url: `/api/conversations/${conversation.id}/name` })).json();
    expect(res.conversation).toMatchObject({ title: "Networking for my exam", titleSource: "user", topic: "Networking", topicSource: "ai" });
  });

  it('"No topic" stays: no new topic after the next answer, and Suggest topics skips it', async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const a = await chat(app, "statistics refresher");
    expect((await store.conversation(a.id))!.topic).toBe("Statistics");
    await app.inject({ method: "PATCH", url: `/api/conversations/${a.id}`, payload: { topic: "" } });
    await app.inject({ method: "PATCH", url: `/api/conversations/${a.id}`, payload: { title: "My stats" } });
    await app.inject({ method: "POST", url: `/api/threads/${a.mainThread.id}/messages`, payload: { content: "mean vs median" } });
    await app.inject({ method: "POST", url: `/api/conversations/${a.id}/name` });
    expect(await store.conversation(a.id)).toMatchObject({ topic: null, topicSource: "user" });
    expect((await app.inject({ method: "POST", url: "/api/topics/suggest" })).json()).toMatchObject({ named: 0 });
    expect((await store.conversation(a.id))!.topic).toBeNull();
  });

  it("Suggest topics fills only chats without one, keeps their names, and never touches yours", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const a = await chat(app, "statistics refresher", false);
    const b = await chat(app, "prompt design tips", false);
    await app.inject({ method: "PATCH", url: `/api/conversations/${b.id}`, payload: { topic: "Prompting" } });
    const before = (await store.conversation(a.id))!.title;
    const res = (await app.inject({ method: "POST", url: "/api/topics/suggest" })).json();
    expect(res).toMatchObject({ named: 1, failed: 0 });
    expect(await store.conversation(a.id)).toMatchObject({ topic: "Statistics", topicSource: "ai", title: before });
    expect((await store.conversation(b.id))!.topic).toBe("Prompting");
  });
});
