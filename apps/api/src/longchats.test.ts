import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { FOLD_AFTER, MAX_UNFOLDED, WINDOW_TOKENS, tokensOf, windowOf } from "./context.ts";
import { openDb, type Db } from "./db.ts";
import { FakeProvider, type ChatContext } from "./provider.ts";
import { Store } from "./store.ts";
import type { Message } from "@study-tree/contracts";

let db: Db;
let store: Store;
beforeEach(async () => {
  db = await openDb("memory");
  store = new Store(db);
});
afterEach(async () => {
  await db.close();
});

/** Remembers what each answer was sent. */
class Recording extends FakeProvider {
  seen: ChatContext[] = [];
  override async *streamAnswer(context: ChatContext, signal: AbortSignal) {
    this.seen.push(context);
    return yield* super.streamAnswer(context, signal);
  }
}

type App = FastifyInstance & { foldsSettled: () => Promise<void> };
const LONG = " filler".repeat(600); // about 1,050 tokens of question; the fake answer repeats it

async function ask(app: App, threadId: string, content: string) {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } });
  const events = res.body.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)));
  await app.foldsSettled();
  return { events, done: events.find((e) => e.type === "done") };
}

async function newChat(app: App) {
  return (await app.inject({ method: "POST", url: "/api/conversations" })).json().mainThread.id as string;
}

const msg = (id: string, role: "user" | "assistant", tokens: number): Message => ({
  id, threadId: "t", role, content: "x".repeat(tokens * 4), status: "complete", model: null,
  inputTokens: null, outputTokens: role === "assistant" ? tokens : null, personaId: null, contextInfo: null, createdAt: "",
});

describe("the window (13 Dec)", () => {
  it("keeps recent messages up to the token budget, starting with a question; earlier ones not in a note are still sent", () => {
    const h = Array.from({ length: 20 }, (_, i) => msg(`m${i}`, i % 2 ? "assistant" : "user", 1000));
    const w = windowOf(h, null);
    const inBudget = h.slice(-8); // 8 x 1,000 = the budget
    expect(tokensOf(h[0]!)).toBe(1000);
    expect(w.toFold.map((m) => m.id)).toEqual(h.slice(0, 12).map((m) => m.id));
    // Nothing is folded yet, so up to MAX_UNFOLDED earlier messages still go in full.
    expect(w.sent.length).toBe(Math.min(20, 8 + MAX_UNFOLDED));
    expect(w.sent.at(-8)!.id).toBe(inBudget[0]!.id);
    // Once the note covers m11, only the budget window is sent.
    const after = windowOf(h, "m11");
    expect(after.sent.map((m) => m.id)).toEqual(inBudget.map((m) => m.id));
    expect(after.notSent).toHaveLength(12);
    expect(after.toFold).toEqual([]);
    expect(WINDOW_TOKENS).toBe(8000);
  });

  it("always keeps the last question and answer, even when they are bigger than the budget", () => {
    const h = [msg("a", "user", 100), msg("b", "assistant", 100), msg("c", "user", 9000), msg("d", "assistant", 9000)];
    expect(windowOf(h, "b").sent.map((m) => m.id)).toEqual(["c", "d"]);
  });
});

describe("long chats don't forget their start (13 Dec)", () => {
  it("a short chat works as before: everything sent, no running note, no index, no tool", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store }) as App;
    const t = await newChat(app);
    for (const q of ["one", "two", "three"]) await ask(app, t, q);
    const last = provider.seen.at(-1)!;
    expect(last.turns.map((x) => x.content).join(" ")).toContain("Fake answer to: one");
    expect(last.lookup).toBeUndefined();
    expect(last.system).not.toContain("Notes so far");
    expect((await app.inject({ method: "GET", url: `/api/threads/${t}/running-note` })).json()).toEqual({ runningNote: null, folding: false });
  });

  it("older messages are folded into a running note once enough have left the window; it is sent, with an index", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store }) as App;
    const t = await newChat(app);
    for (let i = 1; i <= 8; i++) await ask(app, t, `question ${i} [exact:Planted fact ${i}]${LONG}`);

    const note = (await app.inject({ method: "GET", url: `/api/threads/${t}/running-note` })).json().runningNote;
    expect(note.coversQuestions).toBeGreaterThanOrEqual(2);
    expect(note.gist).toContain(`covering questions 1 to ${note.coversQuestions}`);
    expect(note.exact).toContain("Planted fact 1"); // found word for word in question 1: kept
    expect(note.notFound).toEqual([]);

    const { done } = await ask(app, t, "what did we start with? [saw-notes]");
    expect(done.message.content).toContain(`[notes cover 1 to ${note.coversQuestions}]`);
    const info = done.message.contextInfo;
    expect(info.runningNote).toEqual({ coversQuestions: note.coversQuestions });
    expect(info.indexed[0]).toBe(1);
    expect(info.budget).toBe(8000);
    const sent = provider.seen.at(-1)!;
    expect(sent.system).toContain("Q1. question 1");
    expect(sent.system).toContain("- Planted fact 1");
    expect(sent.turns.map((x) => x.content).join(" ")).not.toContain("question 1 [exact");
    expect(sent.lookup?.questions[0]).toBe(1);
    // The chat's detail carries the note for the screen.
    const conv = (await db.query<{ conversation_id: string }>("SELECT conversation_id FROM threads WHERE id = $1", [t])).rows[0]!.conversation_id;
    expect((await app.inject({ method: "GET", url: `/api/conversations/${conv}` })).json().runningNote.coversQuestions).toBe(note.coversQuestions);
  });

  it(`waits until at least ${FOLD_AFTER} messages have left the window`, async () => {
    const app = buildApp({ provider: new FakeProvider(), store }) as App;
    const t = await newChat(app);
    // Each question and its answer is about 2,100 tokens: the budget holds about 3 questions.
    for (let i = 1; i <= 4; i++) await ask(app, t, `q${i}${LONG}`);
    expect((await store.getRunningNote(t))).toBeNull(); // 2 messages out: not yet
    for (let i = 5; i <= 6; i++) await ask(app, t, `q${i}${LONG}`);
    expect((await store.getRunningNote(t))).not.toBeNull();
  });

  it("the Exact check removes a value that isn't in the chat and shows it as not found", async () => {
    const app = buildApp({ provider: new FakeProvider(), store }) as App;
    const t = await newChat(app);
    await ask(app, t, `q1 [fold-miss]${LONG}`);
    for (let i = 2; i <= 7; i++) await ask(app, t, `q${i}${LONG}`);
    const note = (await store.getRunningNote(t))!.note;
    expect(note.exact).not.toContain("Invented 99");
    expect(note.notFound).toEqual(["Invented 99"]);
  });

  it("your edits stay, and the next update builds on them", async () => {
    const app = buildApp({ provider: new FakeProvider(), store }) as App;
    const t = await newChat(app);
    for (let i = 1; i <= 6; i++) await ask(app, t, `q${i}${LONG}`);
    expect(await store.getRunningNote(t)).not.toBeNull();
    const put = await app.inject({
      method: "PUT", url: `/api/threads/${t}/running-note`,
      payload: { gist: "My own gist", points: ["My point"], exact: ["My exact value"], open: ["My question?"] },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().runningNote).toMatchObject({ gist: "My own gist", edited: true, exact: ["My exact value"] });
    for (let i = 7; i <= 10; i++) await ask(app, t, `q${i}${LONG}`);
    const note = (await store.getRunningNote(t))!.note;
    expect(note.points[0]).toBe("My point");
    expect(note.exact).toContain("My exact value"); // yours: never removed by the check
    expect(note.open).toEqual(["My question?"]);
    expect(note.edited).toBe(true);
    // No note yet in another chat: nothing to edit.
    const other = await newChat(app);
    expect((await app.inject({ method: "PUT", url: `/api/threads/${other}/running-note`, payload: { gist: "", points: [], exact: [], open: [] } })).statusCode).toBe(404);
  });

  it("Claude can open an earlier question: the screen is told, What Claude saw lists it, at most 3 per answer", async () => {
    const app = buildApp({ provider: new FakeProvider(), store }) as App;
    const t = await newChat(app);
    for (let i = 1; i <= 7; i++) await ask(app, t, `question ${i}${LONG}`);
    const one = await ask(app, t, "remind me of the first [lookup:1]");
    expect(one.events.find((e) => e.type === "lookup")).toEqual({ type: "lookup", question: 1 });
    expect(one.done.message.content).toContain("[opened Q1: Question 1: question 1");
    expect(one.done.message.contextInfo.lookups).toEqual([1]);

    const many = await ask(app, t, "everything [lookup-many]");
    expect(many.events.filter((e) => e.type === "lookup")).toHaveLength(3);
    expect(many.done.message.content).toContain("(no more lookups)");
    expect(many.done.message.contextInfo.lookups).toEqual([1, 2, 3]);
  });

  it("side chats get their own running note too", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store }) as App;
    const t = await newChat(app);
    await ask(app, t, "what is RAG?");
    const answer = (await store.listMessages(t)).at(-1)!;
    const side = (await app.inject({
      method: "POST", url: `/api/threads/${t}/branches`, payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" },
    })).json().thread.id as string;
    for (let i = 1; i <= 7; i++) await ask(app, side, `side question ${i}${LONG}`);
    expect((await store.getRunningNote(side))?.note.coversQuestions).toBeGreaterThanOrEqual(2);
    await ask(app, side, "and? [saw-notes]");
    const sent = provider.seen.at(-1)!;
    expect(sent.system).toContain("Q1. side question 1");
    expect(sent.turns[0]!.content).toBe("what is RAG?"); // the main chat still comes first
    const detail = (await app.inject({ method: "GET", url: `/api/threads/${side}` })).json();
    expect(detail.runningNote.coversQuestions).toBeGreaterThanOrEqual(2);
  });

  it("when an update fails, the older messages are still sent in full, and the next answer tries again", async () => {
    const provider = new Recording();
    const app = buildApp({ provider, store }) as App;
    const t = await newChat(app);
    await ask(app, t, `q1 [fold-fail]${LONG}`);
    for (let i = 2; i <= 7; i++) await ask(app, t, `q${i}${LONG}`);
    expect(await store.getRunningNote(t)).toBeNull();
    await ask(app, t, "still there?");
    expect(provider.seen.at(-1)!.turns[0]!.content).toContain("q1 [fold-fail]");
  });
});
