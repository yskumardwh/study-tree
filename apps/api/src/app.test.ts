import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_PERSONAS, StreamEvent, type Message } from "@study-tree/contracts";
import { buildApp } from "./app.ts";
import {
  BRANCH_MAIN_MESSAGES,
  BRANCH_SYSTEM_PROMPT,
  buildBranchContext,
  buildMainContext,
  buildSystemPrompt,
  SYSTEM_PROMPT,
  highlightNote,
  MAX_HISTORY_MESSAGES,
  ICON_NAMES,
} from "./context.ts";
import { readFileSync } from "node:fs";
import { openDb, migrate, type Db } from "./db.ts";
import {
  AnswerRefusedError,
  FakeProvider,
  createProvider,
  type AnswerResult,
  type ChatContext,
  type ChatProvider,
} from "./provider.ts";
import { Store, branchTitle, titleFrom } from "./store.ts";

let db: Db;
let store: Store;

beforeEach(async () => {
  db = await openDb("memory");
  store = new Store(db);
});
afterEach(async () => {
  await db.close();
});

function parseEvents(payload: string): StreamEvent[] {
  return payload
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => StreamEvent.parse(JSON.parse(chunk.slice("data: ".length))));
}

describe("GET /api/health", () => {
  it("reports ok and the fake provider", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, provider: "fake", model: null });
  });
});

describe("conversations", () => {
  it("creates, lists and opens a conversation with its main thread", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const created = await app.inject({ method: "POST", url: "/api/conversations" });
    expect(created.statusCode).toBe(201);
    const { conversation, mainThread } = created.json();
    expect(conversation.title).toBe("New chat");
    expect(mainThread.kind).toBe("main");

    const list = await app.inject({ method: "GET", url: "/api/conversations" });
    expect(list.json().conversations).toHaveLength(1);

    const detail = await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` });
    expect(detail.json().messages).toEqual([]);
  });

  it("returns 404 for an unknown conversation", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const res = await app.inject({ method: "GET", url: "/api/conversations/nope" });
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /api/threads/:id/messages", () => {
  it("streams the answer, saves both messages and names the chat after the first question", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();

    const res = await app.inject({
      method: "POST",
      url: `/api/threads/${mainThread.id}/messages`,
      payload: { content: "what is chunking?" },
    });
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseEvents(res.payload);
    expect(events[0]?.type).toBe("user");
    const deltas = events.filter((e) => e.type === "delta");
    expect(deltas.length).toBeGreaterThan(1);
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type !== "done") throw new Error("no done event");
    expect(done.message.content).toBe("Fake answer to: what is chunking?");
    expect(done.conversation.title).toBe("what is chunking?");

    const saved = await store.listMessages(mainThread.id);
    expect(saved.map((m) => [m.role, m.status])).toEqual([["user", "complete"], ["assistant", "complete"]]);

    // The second question does not rename the chat.
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "more" } });
    const again = await store.getConversation(conversation.id);
    expect(again?.conversation.title).toBe("what is chunking?");
  });

  it("rejects an empty message", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const res = await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "   " },
    });
    expect(res.statusCode).toBe(400);
  });

  it("keeps a partial answer as interrupted when the provider fails mid-way", async () => {
    const failing: ChatProvider = {
      name: "fake",
      model: null,
      async *streamAnswer(_c: ChatContext, _s: AbortSignal): AsyncGenerator<string, AnswerResult> {
        yield "Half an ans";
        throw new Error("network down");
      },
      keyPoints: async () => ({ gist: "", points: [], exact: [], open: [], topic: "", model: null, inputTokens: null, outputTokens: null }),
      foldNote: async () => ({ gist: "", points: [], exact: [], open: [], model: null, inputTokens: null, outputTokens: null }),
      nameChat: async () => ({ title: "x", emoji: "x" }),
      quiz: async () => [],
      checkQuiz: async () => [],
      bringBackDraft: async () => "",
      syllabusTopics: async () => ({ topics: [], model: null, inputTokens: 0, outputTokens: 0 }),
      linkTopics: async () => ({ links: [], model: null, inputTokens: 0, outputTokens: 0 }),
      searchTerms: async () => ({ terms: [], model: null, inputTokens: 0, outputTokens: 0 }),
      checkAnswer: async () => ({ checks: [], model: null, inputTokens: 0, outputTokens: 0 }),
      splitClaims: async () => ({ claims: [], model: null, inputTokens: 0, outputTokens: 0 }),
      checkClaims: async () => ({ checks: [], model: null, inputTokens: 0, outputTokens: 0 }),
      topicMap: async () => ({ ideas: [], links: [], inputTokens: 0, outputTokens: 0 }),
      answerShape: async () => ({ points: [], model: null, inputTokens: 0, outputTokens: 0 }),
    };
    const app = buildApp({ provider: failing, store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const res = await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "q" },
    });
    const last = parseEvents(res.payload).at(-1);
    expect(last?.type).toBe("error");
    const saved = await store.listMessages(mainThread.id);
    expect(saved.at(-1)).toMatchObject({ role: "assistant", content: "Half an ans", status: "interrupted" });
  });

  it("shows a refusal message to the learner", async () => {
    const refusing: ChatProvider = {
      name: "fake",
      model: null,
      // eslint-disable-next-line require-yield
      async *streamAnswer(): AsyncGenerator<string, AnswerResult> {
        throw new AnswerRefusedError("Claude declined to answer this. Try asking it another way.");
      },
      keyPoints: async () => ({ gist: "", points: [], exact: [], open: [], topic: "", model: null, inputTokens: null, outputTokens: null }),
      foldNote: async () => ({ gist: "", points: [], exact: [], open: [], model: null, inputTokens: null, outputTokens: null }),
      nameChat: async () => ({ title: "x", emoji: "x" }),
      quiz: async () => [],
      checkQuiz: async () => [],
      bringBackDraft: async () => "",
      syllabusTopics: async () => ({ topics: [], model: null, inputTokens: 0, outputTokens: 0 }),
      linkTopics: async () => ({ links: [], model: null, inputTokens: 0, outputTokens: 0 }),
      searchTerms: async () => ({ terms: [], model: null, inputTokens: 0, outputTokens: 0 }),
      checkAnswer: async () => ({ checks: [], model: null, inputTokens: 0, outputTokens: 0 }),
      splitClaims: async () => ({ claims: [], model: null, inputTokens: 0, outputTokens: 0 }),
      checkClaims: async () => ({ checks: [], model: null, inputTokens: 0, outputTokens: 0 }),
      topicMap: async () => ({ ideas: [], links: [], inputTokens: 0, outputTokens: 0 }),
      answerShape: async () => ({ points: [], model: null, inputTokens: 0, outputTokens: 0 }),
    };
    const app = buildApp({ provider: refusing, store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const res = await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "q" },
    });
    const last = parseEvents(res.payload).at(-1);
    expect(last).toMatchObject({ type: "error", error: "Claude declined to answer this. Try asking it another way." });
  });
});

describe("context builder (main thread)", () => {
  const msg = (role: "user" | "assistant", content: string, status: Message["status"] = "complete"): Message => ({
    id: content, threadId: "t", role, content, status, model: null, inputTokens: null, outputTokens: null, personaId: null, contextInfo: null,
    createdAt: new Date().toISOString(),
  });

  it("adds the new question after the history", () => {
    const ctx = buildMainContext([msg("user", "a"), msg("assistant", "b")], "c");
    expect(ctx.turns).toEqual([
      { role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" },
    ]);
  });

  it("caps history and always starts with a user turn", () => {
    const history: Message[] = [];
    for (let i = 0; i < 30; i++) history.push(msg(i % 2 === 0 ? "user" : "assistant", `m${i}`));
    const ctx = buildMainContext(history, "new");
    expect(ctx.turns[0]?.role).toBe("user");
    expect(ctx.turns.length).toBeLessThanOrEqual(MAX_HISTORY_MESSAGES + 1);
    expect(ctx.turns.at(-1)).toEqual({ role: "user", content: "new" });
  });

  it("merges two user turns in a row and skips failed messages", () => {
    const ctx = buildMainContext([msg("user", "a"), msg("assistant", "x", "failed")], "b");
    expect(ctx.turns).toEqual([{ role: "user", content: "a\n\nb" }]);
  });
});

describe("db and providers", () => {
  it("runs migrations once", async () => {
    await migrate(db);
    const res = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM schema_migrations");
    expect(res.rows[0]?.n).toBe(20); // 1: tables; 2: emoji, title source, pinned; 3: key points; 4: branch title source; 5: notes; 6: personas; 7: bring back, what Claude saw; 8: answer versions; 9: chat topics; 10: notes with headings; 11: running notes; 12: web search switch; 13: subjects, books and pages; 14: syllabus topics and their pages; 15: chats linked to a subject and topic; 16: right check answers per topic; 17: page vectors for smarter search; 18: subject map ideas and links; 19: exam coach (taught date, plans, spend); 20: what went to Google
  });

  it("titles long questions to 60 characters", () => {
    expect(titleFrom("x".repeat(100)).length).toBeLessThanOrEqual(60);
  });

  it("defaults to the fake provider and rejects unknown ones", async () => {
    expect((await createProvider({})).name).toBe("fake");
    await expect(createProvider({ PROVIDER: "other" })).rejects.toThrow(/Unknown PROVIDER/);
    await expect(createProvider({ PROVIDER: "fake", CLAUDE_EFFORT: "huge" })).resolves.toBeDefined();
  });
});

/** A fake that remembers what the AI was shown. */
class RecordingProvider extends FakeProvider {
  seen: ChatContext[] = [];
  override streamAnswer(context: ChatContext, signal: AbortSignal) {
    this.seen.push(context);
    return super.streamAnswer(context, signal);
  }
}

async function chatWithTwoAnswers(app: ReturnType<typeof buildApp>) {
  const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
  for (const q of ["what is RAG?", "what is chunking?"]) {
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: q } });
  }
  const messages = await store.listMessages(mainThread.id);
  return { mainThread, conversation, messages };
}

describe("branches (highlight to ask)", () => {
  it("creates a branch on a highlighted answer, names it after the first question, and lists it", async () => {
    const provider = new RecordingProvider();
    const app = buildApp({ provider, store });
    const { mainThread, conversation, messages } = await chatWithTwoAnswers(app);
    const firstAnswer = messages[1]!;

    const created = await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: firstAnswer.id, start: 0, end: 11, quote: "Fake answer" },
    });
    expect(created.statusCode).toBe(201);
    const branch = created.json().thread;
    expect(branch).toMatchObject({ kind: "branch", parentThreadId: mainThread.id, title: "New branch" });

    const res = await app.inject({
      method: "POST", url: `/api/threads/${branch.id}/messages`, payload: { content: "why fake?" },
    });
    const events = parseEvents(res.payload);
    expect(events[0]).toMatchObject({ type: "user", thread: { title: "Fake answer: why fake?" } });

    // The branch saw the main chat only up to the highlighted answer, then the quote, then the question.
    const ctx = provider.seen.at(-1)!;
    expect(ctx.system).toBe(BRANCH_SYSTEM_PROMPT);
    const text = ctx.turns.map((t) => t.content).join(" | ");
    expect(text).toContain("what is RAG?");
    expect(text).not.toContain("what is chunking?");
    expect(ctx.turns.at(-1)?.content).toBe(`${highlightNote("Fake answer")}

why fake?`);

    // The chat keeps its own title; the branch shows up in the conversation.
    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json();
    expect(detail.conversation.title).toBe("what is RAG?");
    expect(detail.branches.map((b: { title: string }) => b.title)).toEqual(["Fake answer: why fake?"]);
    const opened = (await app.inject({ method: "GET", url: `/api/threads/${branch.id}` })).json();
    expect(opened.messages).toHaveLength(2);
  });

  it("lets the learner rename a branch, and a renamed branch keeps its name", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, messages } = await chatWithTwoAnswers(app);
    const branch = (await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: messages[1]!.id, start: 0, end: 4, quote: "Fake" },
    })).json().thread;
    const renamed = await app.inject({ method: "PATCH", url: `/api/threads/${branch.id}`, payload: { title: "Chunk sizes" } });
    expect(renamed.json().thread.title).toBe("Chunk sizes");
    await app.inject({ method: "POST", url: `/api/threads/${branch.id}/messages`, payload: { content: "q" } });
    expect((await store.getThread(branch.id))?.title).toBe("Chunk sizes");
    const main = await app.inject({ method: "PATCH", url: `/api/threads/${mainThread.id}`, payload: { title: "x" } });
    expect(main.statusCode).toBe(400);
  });

  it("refuses a branch on a message from another chat, or on a message that is not in its parent", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const a = await chatWithTwoAnswers(app);
    const b = await chatWithTwoAnswers(app);
    const wrong = await app.inject({
      method: "POST", url: `/api/threads/${a.mainThread.id}/branches`,
      payload: { messageId: b.messages[1]!.id, start: 0, end: 4, quote: "Fake" },
    });
    expect(wrong.statusCode).toBe(400);
    const branch = (await app.inject({
      method: "POST", url: `/api/threads/${a.mainThread.id}/branches`,
      payload: { messageId: a.messages[1]!.id, start: 0, end: 4, quote: "Fake" },
    })).json().thread;
    const nested = await app.inject({
      method: "POST", url: `/api/threads/${branch.id}/branches`,
      payload: { messageId: a.messages[1]!.id, start: 0, end: 4, quote: "Fake" },
    });
    expect(nested.statusCode).toBe(400);
  });

  it("nested side chats (12 Dec): a side chat inside a side chat, 5 levels at most; Claude sees the whole trail", async () => {
    const provider = new RecordingProvider();
    const app = buildApp({ provider, store });
    const { mainThread, conversation, messages } = await chatWithTwoAnswers(app);
    let parent = mainThread.id;
    let answerId = messages[1]!.id;
    const made: string[] = [];
    for (let level = 1; level <= 5; level++) {
      const res = await app.inject({
        method: "POST", url: `/api/threads/${parent}/branches`,
        payload: { messageId: answerId, start: 0, end: 4, quote: `Fake ${level}` },
      });
      expect(res.statusCode).toBe(201);
      const t = res.json().thread;
      expect(t.parentThreadId).toBe(parent);
      made.push(t.id);
      await app.inject({ method: "POST", url: `/api/threads/${t.id}/messages`, payload: { content: `question at level ${level}` } });
      const msgs = await store.listMessages(t.id);
      answerId = msgs.at(-1)!.id;
      parent = t.id;
    }
    // Level 5 is the deepest: no side chat inside it.
    const sixth = await app.inject({
      method: "POST", url: `/api/threads/${parent}/branches`,
      payload: { messageId: answerId, start: 0, end: 4, quote: "Fake" },
    });
    expect(sixth.statusCode).toBe(400);
    expect(sixth.json().error).toContain("5 levels");

    // At level 5, Claude saw the main chat up to the first highlight, every level's question and highlight, in order.
    const text = provider.seen.at(-1)!.turns.map((t) => t.content).join(" | ");
    expect(text).toContain("what is RAG?");
    expect(text).not.toContain("what is chunking?");
    let at = -1;
    for (let level = 1; level <= 5; level++) {
      const q = text.indexOf(highlightNote(`Fake ${level}`));
      expect(q).toBeGreaterThan(at);
      at = q;
      if (level < 5) expect(text).toContain(`question at level ${level}`);
    }
    expect(text.endsWith("question at level 5")).toBe(true);

    // Every level is listed with its chat.
    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json();
    expect(detail.branches.map((b: { id: string }) => b.id).sort()).toEqual([...made].sort());
  });

  it("nested side chats: removing a side chat removes the side chats inside it", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, messages } = await chatWithTwoAnswers(app);
    const outer = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`, payload: { messageId: messages[1]!.id, start: 0, end: 4, quote: "Fake" } })).json().thread;
    await app.inject({ method: "POST", url: `/api/threads/${outer.id}/messages`, payload: { content: "why?" } });
    const inner = (await app.inject({ method: "POST", url: `/api/threads/${outer.id}/branches`, payload: { messageId: (await store.listMessages(outer.id)).at(-1)!.id, start: 0, end: 4, quote: "Fake" } })).json().thread;
    await db.query("DELETE FROM threads WHERE id = $1", [outer.id]);
    expect(await store.getThread(inner.id)).toBeNull();
  });

  it("bring back (12 Dec): a side chat's lesson goes under its words; again replaces it; Claude sees it in that thread", async () => {
    const provider = new RecordingProvider();
    const app = buildApp({ provider, store });
    const { mainThread, conversation, messages } = await chatWithTwoAnswers(app);
    const side = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`, payload: { messageId: messages[1]!.id, start: 0, end: 4, quote: "Fake" } })).json().thread;

    // Nothing to bring back before the side chat has an answer.
    const early = await app.inject({ method: "PUT", url: `/api/threads/${side.id}/bring-back`, payload: { body: "x" } });
    expect(early.statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: `/api/threads/${mainThread.id}/bring-back`, payload: { body: "x" } })).statusCode).toBe(400);

    await app.inject({ method: "POST", url: `/api/threads/${side.id}/messages`, payload: { content: "what does it mean?" } });
    const draft = await app.inject({ method: "POST", url: `/api/threads/${side.id}/bring-back/draft` });
    expect(draft.statusCode).toBe(200);
    expect(draft.json().draft).toContain("Fake draft");

    const first = await app.inject({ method: "PUT", url: `/api/threads/${side.id}/bring-back`, payload: { body: "It means the first thing." } });
    expect(first.statusCode).toBe(200);
    expect(first.json().note).toMatchObject({ kind: "brought", branchThreadId: side.id, messageId: messages[1]!.id, quote: "Fake", body: "It means the first thing." });
    const again = await app.inject({ method: "PUT", url: `/api/threads/${side.id}/bring-back`, payload: { body: "It means the second thing." } });
    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json();
    const brought = detail.notes.filter((n: { kind: string }) => n.kind === "brought");
    expect(brought).toHaveLength(1);
    expect(brought[0].id).toBe(again.json().note.id);

    // The next main question: the note is in what Claude sees, and the answer records it.
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "next question" } });
    expect(provider.seen.at(-1)!.system).toContain('About "Fake": It means the second thing.');
    const answer = (await store.listMessages(mainThread.id)).at(-1)!;
    expect(answer.contextInfo).toMatchObject({ broughtNoteIds: [brought[0].id], levels: [], budget: 8000 });
    expect(answer.contextInfo!.messageIds).toEqual(messages.map((m) => m.id));

    // If the side chat is ever gone, the note stays, without its link.
    await db.query("DELETE FROM threads WHERE id = $1", [side.id]); // the app keeps side chats with messages; this is the database rule
    const kept = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json().notes;
    expect(kept.find((n: { kind: string }) => n.kind === "brought")).toMatchObject({ branchThreadId: null, body: "It means the second thing." });
  });

  it("bring back: a side chat inside a side chat comes back one level up; What Claude saw lists each level", async () => {
    const provider = new RecordingProvider();
    const app = buildApp({ provider, store });
    const { mainThread, messages } = await chatWithTwoAnswers(app);
    const outer = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`, payload: { messageId: messages[1]!.id, start: 0, end: 4, quote: "Fake" } })).json().thread;
    await app.inject({ method: "POST", url: `/api/threads/${outer.id}/messages`, payload: { content: "why?" } });
    const outerAnswer = (await store.listMessages(outer.id)).at(-1)!;
    const inner = (await app.inject({ method: "POST", url: `/api/threads/${outer.id}/branches`, payload: { messageId: outerAnswer.id, start: 0, end: 4, quote: "Fake" } })).json().thread;
    await app.inject({ method: "POST", url: `/api/threads/${inner.id}/messages`, payload: { content: "deeper?" } });
    const innerAnswer = (await store.listMessages(inner.id)).at(-1)!;
    expect(innerAnswer.contextInfo!.levels.map((l) => l.threadId)).toEqual([mainThread.id, outer.id]);
    expect(innerAnswer.contextInfo!.levels[0]!.messageIds).toEqual([messages[0]!.id, messages[1]!.id]);
    expect(innerAnswer.contextInfo!.budget).toBe(8000);

    const note = (await app.inject({ method: "PUT", url: `/api/threads/${inner.id}/bring-back`, payload: { body: "Deeper lesson." } })).json().note;
    expect(note.messageId).toBe(outerAnswer.id);
    // Asked again in the outer side chat: Claude sees it there; the main chat does not get it.
    await app.inject({ method: "POST", url: `/api/threads/${outer.id}/messages`, payload: { content: "and then?" } });
    expect(provider.seen.at(-1)!.system).toContain("Deeper lesson.");
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "main again" } });
    expect(provider.seen.at(-1)!.system).not.toContain("Deeper lesson.");
  });
});

describe("context builder (branch)", () => {
  const msg = (id: string, role: "user" | "assistant"): Message => ({
    id, threadId: "t", role, content: id, status: "complete", model: null, inputTokens: null, outputTokens: null, personaId: null, contextInfo: null,
    createdAt: new Date().toISOString(),
  });

  it("sees at most N main messages ending at the anchor, never later ones", () => {
    const main: Message[] = [];
    for (let i = 0; i < 20; i++) main.push(msg(`m${i}`, i % 2 === 0 ? "user" : "assistant"));
    const ctx = buildBranchContext({
      mainMessages: main, anchorMessageId: "m11", quote: "q", branchMessages: [], newQuestion: "why?",
    });
    const all = ctx.turns.map((t) => t.content).join(" ");
    expect(all).toContain("m11");
    expect(all).not.toContain("m12");
    expect(all).not.toContain(`m${11 - BRANCH_MAIN_MESSAGES}`);
    expect(ctx.turns[0]?.role).toBe("user");
    expect(ctx.turns.at(-1)?.content).toBe(`${highlightNote("q")}

why?`);
  });

  const TWO_LINES = `line 1
line 2`;

  it("keeps the quote before the branch's own messages", () => {
    const ctx = buildBranchContext({
      mainMessages: [msg("u", "user"), msg("a", "assistant")], anchorMessageId: "a", quote: TWO_LINES,
      branchMessages: [msg("b1", "user"), msg("b2", "assistant")], newQuestion: "more",
    });
    expect(ctx.turns.map((t) => t.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(ctx.turns[2]?.content).toBe(`${highlightNote(TWO_LINES)}

b1`);
    expect(highlightNote(TWO_LINES)).toContain(`> line 1
> line 2`);
  });
});

describe("branch names (fix 4)", () => {
  it("joins a short question to the highlighted words, keeps longer questions as they are", () => {
    expect(branchTitle("embeddings", "explain")).toBe("embeddings: explain");
    expect(branchTitle("embeddings", "what about this")).toBe("embeddings: what about this");
    expect(branchTitle("embeddings", "why do we need them?")).toBe("why do we need them?");
    expect(branchTitle(null, "explain")).toBe("explain");
    const long = branchTitle("a very long highlighted passage about vector databases and search", "why");
    expect(long.startsWith("a very long highlighted passage…: why")).toBe(true);
  });
});

describe("try again (fix 5)", () => {
  async function unanswered() {
    const failing: ChatProvider = {
      name: "fake",
      model: null,
      // eslint-disable-next-line require-yield
      async *streamAnswer(): AsyncGenerator<string, AnswerResult> {
        throw new Error("no credits");
      },
      keyPoints: async () => ({ gist: "", points: [], exact: [], open: [], topic: "", model: null, inputTokens: null, outputTokens: null }),
      foldNote: async () => ({ gist: "", points: [], exact: [], open: [], model: null, inputTokens: null, outputTokens: null }),
      nameChat: async () => ({ title: "x", emoji: "x" }),
      quiz: async () => [],
      checkQuiz: async () => [],
      bringBackDraft: async () => "",
      syllabusTopics: async () => ({ topics: [], model: null, inputTokens: 0, outputTokens: 0 }),
      linkTopics: async () => ({ links: [], model: null, inputTokens: 0, outputTokens: 0 }),
      searchTerms: async () => ({ terms: [], model: null, inputTokens: 0, outputTokens: 0 }),
      checkAnswer: async () => ({ checks: [], model: null, inputTokens: 0, outputTokens: 0 }),
      splitClaims: async () => ({ claims: [], model: null, inputTokens: 0, outputTokens: 0 }),
      checkClaims: async () => ({ checks: [], model: null, inputTokens: 0, outputTokens: 0 }),
      topicMap: async () => ({ ideas: [], links: [], inputTokens: 0, outputTokens: 0 }),
      answerShape: async () => ({ points: [], model: null, inputTokens: 0, outputTokens: 0 }),
    };
    const broken = buildApp({ provider: failing, store });
    const { mainThread } = (await broken.inject({ method: "POST", url: "/api/conversations" })).json();
    await broken.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "hi" } });
    const [question] = await store.listMessages(mainThread.id);
    return { mainThread, question: question! };
  }

  it("answers the last unanswered question without saving it twice", async () => {
    const { mainThread, question } = await unanswered();
    const app = buildApp({ provider: new FakeProvider(), store });
    const res = await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { retryMessageId: question.id },
    });
    const events = parseEvents(res.payload);
    expect(events[0]).toMatchObject({ type: "user", message: { id: question.id } });
    expect(events.at(-1)).toMatchObject({ type: "done", message: { content: "Fake answer to: hi" } });
    const saved = await store.listMessages(mainThread.id);
    expect(saved.map((m) => `${m.role}:${m.content}`)).toEqual(["user:hi", "assistant:Fake answer to: hi"]);
  });

  it("refuses to retry a question that already has an answer", async () => {
    const { mainThread, question } = await unanswered();
    const app = buildApp({ provider: new FakeProvider(), store });
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { retryMessageId: question.id } });
    const again = await app.inject({
      method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { retryMessageId: question.id },
    });
    expect(again.statusCode).toBe(400);
  });
});

describe("chat names (UX review item 2)", () => {
  async function ask(app: ReturnType<typeof buildApp>, threadId: string, content: string) {
    const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } });
    return parseEvents(res.payload).find((e) => e.type === "done");
  }

  it("skips greetings and one-word replies, then names the chat after the first real question", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const hi = await ask(app, mainThread.id, "Hi!");
    expect(hi?.type === "done" && hi.conversation.title).toBe("New chat");
    const real = await ask(app, mainThread.id, "what is RAG");
    expect(real?.type === "done" && real.conversation.title).toBe("what is RAG");
    const later = await ask(app, mainThread.id, "and how do embeddings work?");
    expect(later?.type === "done" && later.conversation.title).toBe("what is RAG");
  });

  it("can be renamed, and a name you gave is kept", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const res = await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { title: "  RAG notes " } });
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation.title).toBe("RAG notes");
    const done = await ask(app, mainThread.id, "what is RAG");
    expect(done?.type === "done" && done.conversation.title).toBe("RAG notes");
    const bad = await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { title: " " } });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: "PATCH", url: "/api/conversations/nope", payload: { title: "x" } });
    expect(missing.statusCode).toBe(404);
  });

  it("renames an old chat called 'hi' after its first real question, without moving it in the list", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const older = await store.createConversation();
    const newer = await store.createConversation();
    await store.addMessage({ threadId: older.mainThread.id, role: "user", content: "hi", status: "complete" });
    await store.addMessage({ threadId: older.mainThread.id, role: "user", content: "what is RAG", status: "complete" });
    await db.query("UPDATE conversations SET title = 'hi', updated_at = now() - interval '1 day' WHERE id = $1", [older.conversation.id]);
    await db.query("UPDATE conversations SET title = 'yes' WHERE id = $1", [newer.conversation.id]); // no real question yet
    const list = (await app.inject({ method: "GET", url: "/api/conversations" })).json().conversations;
    expect(list.map((c: { title: string }) => c.title)).toEqual(["yes", "what is RAG"]);
  });
});

describe("UI pass 2: names by Claude, pins, search, study week", () => {
  async function ask(app: ReturnType<typeof buildApp>, threadId: string, content: string) {
    await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } });
  }

  it("4a: names the chat once from its first real exchange, never over your own name", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const early = (await app.inject({ method: "POST", url: `/api/conversations/${conversation.id}/name` })).json();
    expect(early.conversation.titleSource).toBe("auto"); // nothing to name from yet
    await ask(app, mainThread.id, "hi");
    await ask(app, mainThread.id, "can you give me the syllabus for the AWS exam please");
    const named = (await app.inject({ method: "POST", url: `/api/conversations/${conversation.id}/name` })).json();
    expect(named.conversation).toMatchObject({ title: "can you give me the syllabus", emoji: "🌱", titleSource: "ai" });
    await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { title: "Mine" } });
    const again = (await app.inject({ method: "POST", url: `/api/conversations/${conversation.id}/name` })).json();
    expect(again.conversation).toMatchObject({ title: "Mine", titleSource: "user" });
  });

  it("4a: a failed naming call keeps the name", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await ask(app, mainThread.id, "explain chunking [name-fails]");
    const res = await app.inject({ method: "POST", url: `/api/conversations/${conversation.id}/name` });
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({ title: "explain chunking [name-fails]", titleSource: "auto" });
  });

  it("8c: pins and emojis; counts questions and where branches hang for the sprig", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await ask(app, mainThread.id, "first question");
    await ask(app, mainThread.id, "second question");
    const msgs = await store.listMessages(mainThread.id);
    const secondAnswer = msgs[3]!;
    const { thread: b } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: secondAnswer.id, start: 0, end: 4, quote: "Fake" } })).json();
    await ask(app, b.id, "in the branch"); // an empty branch is not counted (fix 2)
    const res = await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { pinned: true, emoji: "📚" } });
    expect(res.json().conversation).toMatchObject({ pinned: true, emoji: "📚", questionCount: 2, branchAt: [2], title: "first question" });
    const bad = await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: {} });
    expect(bad.statusCode).toBe(400);
  });

  it("8b and 8e: search finds chats, questions and branches; activity lists when you asked", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await ask(app, mainThread.id, "what is vector search_100%");
    const hits = (await app.inject({ method: "GET", url: "/api/search?q=vector" })).json().hits;
    expect(hits.map((h: { kind: string }) => h.kind).sort()).toEqual(["answer", "chat", "question"]); // fix 1: answers too
    expect((await app.inject({ method: "GET", url: "/api/search?q=_100%25" })).json().hits.length).toBe(3); // _ and % are literal (chat, question, answer)
    expect((await app.inject({ method: "GET", url: "/api/search?q=x" })).json().hits).toEqual([]);
    const activity = (await app.inject({ method: "GET", url: "/api/activity" })).json();
    expect(activity.askedAt).toHaveLength(1);
  });
});

describe("parseChatName (4a)", () => {
  it("reads Claude's JSON, with or without text around it, and rejects junk", async () => {
    const { parseChatName } = await import("./claude.ts");
    expect(parseChatName('{"title": "AWS GenAI  syllabus.", "emoji": "🎓"}')).toEqual({ title: "AWS GenAI syllabus", emoji: "🎓" });
    expect(parseChatName('Sure:\n{"title":"RAG basics","emoji":"🔎"}\n')).toEqual({ title: "RAG basics", emoji: "🔎" });
    expect(() => parseChatName("no json")).toThrow();
    expect(() => parseChatName('{"title": "", "emoji": "x"}')).toThrow();
  });
});

describe("step 5: key points (F5) and the revision page (F6)", () => {
  async function branchWith(app: ReturnType<typeof buildApp>, question: string) {
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is RAG" } });
    const answer = (await store.listMessages(mainThread.id))[1]!;
    const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json();
    if (question) await app.inject({ method: "POST", url: `/api/threads/${thread.id}/messages`, payload: { content: question } });
    return thread as { id: string };
  }

  it("makes key points from the branch, fills an empty topic, keeps your own topic, and remakes on request", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const empty = await branchWith(app, "");
    const none = await app.inject({ method: "POST", url: `/api/threads/${empty.id}/key-points` });
    expect(none.statusCode).toBe(400); // nothing to learn from yet

    const b = await branchWith(app, "why chunks? [topic:RAG]");
    const made = (await app.inject({ method: "POST", url: `/api/threads/${b.id}/key-points` })).json();
    expect(made.keyPoints.points).toEqual(["This branch had 2 messages.", "It started from: Fake", "Fake point three."]);
    expect(made.thread.topic).toBe("RAG");
    const detail = (await app.inject({ method: "GET", url: `/api/threads/${b.id}` })).json();
    expect(detail.keyPoints.fromMessageId).toBe(detail.messages.at(-1).id);

    await app.inject({ method: "PATCH", url: `/api/threads/${b.id}`, payload: { topic: "Retrieval" } });
    await app.inject({ method: "POST", url: `/api/threads/${b.id}/messages`, payload: { content: "and overlap?" } });
    const again = (await app.inject({ method: "POST", url: `/api/threads/${b.id}/key-points` })).json();
    expect(again.keyPoints.points[0]).toBe("This branch had 4 messages.");
    expect(again.thread.topic).toBe("Retrieval"); // your topic wins over the suggestion
    const cleared = (await app.inject({ method: "PATCH", url: `/api/threads/${b.id}`, payload: { topic: "" } })).json();
    expect(cleared.thread.topic).toBeNull();
  });

  it("shows a failure to make key points as a message, and saves nothing", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const b = await branchWith(app, "tell me [points-fail]");
    const res = await app.inject({ method: "POST", url: `/api/threads/${b.id}/key-points` });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/Try again/);
    expect(await store.getKeyPoints(b.id)).toBeNull();
  });

  it("lists every branch for revision, with its chat and key points; marks a branch revised", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const b = await branchWith(app, "revise me [topic:Testing]");
    await app.inject({ method: "POST", url: `/api/threads/${b.id}/key-points` });
    const items = (await app.inject({ method: "GET", url: "/api/revision" })).json().items;
    const mine = items.find((i: { thread: { id: string } }) => i.thread.id === b.id);
    expect(mine).toMatchObject({ answers: 1, emoji: null, thread: { topic: "Testing", lastRevisedAt: null } });
    expect(mine.keyPoints.points).toHaveLength(3);
    const revised = (await app.inject({ method: "POST", url: `/api/threads/${b.id}/revised` })).json();
    expect(revised.thread.lastRevisedAt).not.toBeNull();
  });

  it("asks Claude to reuse existing topics, and sends only the branch", async () => {
    const { branchTranscript } = await import("./claude.ts");
    const text = branchTranscript({ quote: "chunk by meaning", topics: [], turns: [
      { role: "user", content: "why?" }, { role: "assistant", content: "Because." },
    ] });
    expect(text).toBe("They highlighted: «chunk by meaning»\n\nLearner: why?\n\nTeacher: Because.");
  });
});

describe("branch names and the margin peek (11 Dec)", () => {
  it("marks a renamed branch as yours, and gives the revision list each branch's first answer", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is RAG" } });
    const answer = (await store.listMessages(mainThread.id))[1]!;
    const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json();
    expect(thread.titleSource).toBe("auto");
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/messages`, payload: { content: "explain" } });
    const item = (await app.inject({ method: "GET", url: "/api/revision" })).json().items
      .find((i: { thread: { id: string } }) => i.thread.id === thread.id);
    expect(item.firstAnswer).toMatch(/^Fake answer to: /);
    const renamed = (await app.inject({ method: "PATCH", url: `/api/threads/${thread.id}`, payload: { title: "Mine" } })).json();
    expect(renamed.thread.titleSource).toBe("user");
  });
});

describe("search and empty branches (11 Dec, fixes 1 and 2)", () => {
  it("finds a branch by its highlighted words and an answer by its text; an empty branch can be removed, one with messages cannot", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "zebrafish facts" } });
    const answer = (await store.listMessages(mainThread.id))[1]!;
    const branch = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json().thread;
    const empty = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 5, end: 11, quote: "answer" } })).json().thread;
    await app.inject({ method: "POST", url: `/api/threads/${branch.id}/messages`, payload: { content: "why stripes?" } });

    const hits = (await app.inject({ method: "GET", url: "/api/search?q=zebrafish" })).json().hits;
    expect(hits.some((h: { kind: string }) => h.kind === "answer")).toBe(true);
    const byQuestion = (await app.inject({ method: "GET", url: "/api/search?q=stripes" })).json().hits;
    expect(byQuestion.find((h: { kind: string }) => h.kind === "branch")?.threadId).toBe(branch.id);

    const revision = (await app.inject({ method: "GET", url: "/api/revision" })).json().items;
    expect(revision.some((i: { thread: { id: string } }) => i.thread.id === empty.id)).toBe(false);
    expect((await app.inject({ method: "DELETE", url: `/api/threads/${branch.id}` })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: `/api/threads/${empty.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: `/api/threads/${empty.id}` })).statusCode).toBe(404);
  });
});

describe("Test me (11 Dec, idea B)", () => {
  it("needs key points first; then asks 3 questions and checks the replies", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "quiz source" } });
    const answer = (await store.listMessages(mainThread.id))[1]!;
    const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json();
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/messages`, payload: { content: "tell me more" } });
    expect((await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz` })).statusCode).toBe(400);
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/key-points` });
    const { questions } = (await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz` })).json();
    expect(questions).toHaveLength(3);
    const res = await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz/check`,
      payload: { items: [{ question: questions[0], reply: "I highlighted fake" }, { question: questions[1], reply: "" }] } });
    expect(res.json().results.map((r: { verdict: string }) => r.verdict)).toEqual(["right", "wrong"]);
    expect((await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz/check`, payload: { items: [] } })).statusCode).toBe(400);
  });
});

describe("main page (11 Dec): redo, edit, notes, usage", () => {
  async function chatWithAnswer(app: ReturnType<typeof buildApp>, question = "what is RAG") {
    const { mainThread, conversation } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: question } });
    const [q, a] = await store.listMessages(mainThread.id);
    return { mainThread, conversation, q: q!, a: a! };
  }

  it("asks the last question again; the old answer is kept as version 1 and can be shown again (13 Dec)", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, conversation, q, a } = await chatWithAnswer(app);
    const res = await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id, how: "simpler" } });
    const events = parseEvents(res.payload);
    expect(events[0]).toMatchObject({ type: "user", message: { id: q.id, content: "what is RAG" } });
    // Same id (side chats and notes keep their place), version 2 of 2; the wish reached Claude, the question is unchanged.
    expect(events.at(-1)).toMatchObject({ type: "done", message: { id: a.id, version: { n: 2, of: 2 } } });
    let saved = await store.listMessages(mainThread.id);
    expect(saved.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(saved[0]!.content).toBe("what is RAG");
    expect(saved[1]!.content).toContain("more simply");

    const back = await app.inject({ method: "POST", url: `/api/messages/${a.id}/show`, payload: { n: 1 } });
    expect(back.json().message).toMatchObject({ id: a.id, content: "Fake answer to: what is RAG", version: { n: 1, of: 2 } });
    saved = await store.listMessages(mainThread.id);
    expect(saved[1]!.content).toBe("Fake answer to: what is RAG");
    expect((await app.inject({ method: "POST", url: `/api/messages/${a.id}/show`, payload: { n: 7 } })).statusCode).toBe(404);

    // A third version gets number 3; both answers' cost still counts.
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id } });
    expect((await store.getMessage(a.id))!.version).toEqual({ n: 3, of: 3, ns: [1, 2, 3] });
    const usage = await store.usage(conversation.id);
    expect(usage.reduce((s, u) => s + u.outputTokens, 0)).toBeGreaterThan(0);
  });

  it("edits the last question, then answers the new words", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, q } = await chatWithAnswer(app, "what is RGA");
    const res = await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`,
      payload: { redoMessageId: q.id, content: "what is RAG" } });
    const events = parseEvents(res.payload);
    expect(events[0]).toMatchObject({ type: "user", message: { id: q.id, content: "what is RAG" } });
    // The chat was named after the typo; it takes the new words.
    expect(events.at(-1)).toMatchObject({ type: "done", conversation: { title: "what is RAG" } });
    const saved = await store.listMessages(mainThread.id);
    expect(saved.map((m) => `${m.role}:${m.content}`)).toEqual(["user:what is RAG", "assistant:Fake answer to: what is RAG"]);
    // Version 1 comes back with the question it answered.
    await app.inject({ method: "POST", url: `/api/messages/${saved[1]!.id}/show`, payload: { n: 1 } });
    expect((await store.listMessages(mainThread.id)).map((m) => `${m.role}:${m.content}`))
      .toEqual(["user:what is RGA", "assistant:Fake answer to: what is RGA"]);
  });

  it("only redoes the last question; an answer with a note is answered again and the note stays on it (13 Dec)", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, q, a } = await chatWithAnswer(app);
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "second" } });
    const second = (await store.listMessages(mainThread.id))[2]!;
    const older = await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id } });
    expect(older.statusCode).toBe(400);

    const last = (await store.listMessages(mainThread.id))[3]!;
    const note = await app.inject({ method: "POST", url: `/api/messages/${last.id}/notes`,
      payload: { start: 0, end: 4, quote: "Fake", body: "my words" } });
    expect(note.statusCode).toBe(201);
    const again = await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: second.id } });
    expect(again.statusCode).toBe(200);
    expect((await store.getMessage(last.id))!.version).toEqual({ n: 2, of: 2, ns: [1, 2] });
    expect((await store.listNotes((await store.getThread(mainThread.id))!.conversationId)).map((n) => n.messageId)).toEqual([last.id]);
    expect(a.id).toBeTruthy();
  });

  it("adds, edits, lists and deletes notes; Revision shows them with their question", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { conversation, q, a } = await chatWithAnswer(app);
    expect((await app.inject({ method: "POST", url: `/api/messages/${q.id}/notes`,
      payload: { start: 0, end: 4, quote: "what", body: "x" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/messages/${a.id}/notes`,
      payload: { start: 0, end: 4, quote: "Fake", body: "   " } })).statusCode).toBe(400);
    const { note } = (await app.inject({ method: "POST", url: `/api/messages/${a.id}/notes`,
      payload: { start: 0, end: 4, quote: "Fake", body: "Fake means made up" } })).json();
    const edited = (await app.inject({ method: "PATCH", url: `/api/notes/${note.id}`, payload: { body: "Fake = made up" } })).json();
    expect(edited.note.body).toBe("Fake = made up");

    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json();
    expect(detail.notes.map((n: { body: string }) => n.body)).toEqual(["Fake = made up"]);
    const revision = (await app.inject({ method: "GET", url: "/api/revision" })).json();
    expect(revision.notes[0]).toMatchObject({ body: "Fake = made up", question: "what is RAG", conversationId: conversation.id });

    expect((await app.inject({ method: "DELETE", url: `/api/notes/${note.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: `/api/notes/${note.id}` })).statusCode).toBe(404);
  });

  it("adds up the tokens of every answer in the chat, branches included", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { conversation, mainThread, a } = await chatWithAnswer(app);
    const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: a.id, start: 0, end: 4, quote: "Fake" } })).json();
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/messages`, payload: { content: "more" } });
    const answers = [a, (await store.listMessages(thread.id))[1]!];
    const detail = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json();
    expect(detail.usage).toEqual([{
      model: "fake",
      inputTokens: answers.reduce((n, m) => n + (m.inputTokens ?? 0), 0),
      outputTokens: answers.reduce((n, m) => n + (m.outputTokens ?? 0), 0),
    }]);
    expect(detail.usage[0].inputTokens).toBeGreaterThan(0);
  });
});

describe("personas (11 Dec): who answers, About you, goal", () => {
  /** A fake AI that also keeps the system prompt of each request. */
  function recording() {
    const fake = new FakeProvider();
    const systems: string[] = [];
    const provider: ChatProvider = Object.assign(Object.create(Object.getPrototypeOf(fake)), fake, {
      streamAnswer(context: ChatContext, signal: AbortSignal) {
        systems.push(context.system);
        return fake.streamAnswer(context, signal);
      },
    });
    return { provider, systems };
  }
  const teacher = BUILT_IN_PERSONAS[0]!;
  const coach = BUILT_IN_PERSONAS.find((p) => p.id === "exam-coach")!;

  it("builds the prompt from its parts, and the default is exactly today's prompt", () => {
    expect(buildSystemPrompt({ persona: teacher })).toBe(SYSTEM_PROMPT);
    expect(buildSystemPrompt({ persona: teacher, branch: true })).toBe(BRANCH_SYSTEM_PROMPT);

    const full = buildSystemPrompt({
      persona: { id: "own-1", role: "You are a principal automation architect.", how: "Give trade-offs." },
      background: "Senior SDET",
      goal: "design a framework",
    });
    expect(full.startsWith("You are a principal automation architect, helping one learner study.")).toBe(true);
    expect(full).toContain('The learner says about themself: "Senior SDET". Use this only when it helps the answer.');
    expect(full).toContain('Their goal for this chat: "design a framework".');
    expect(full).toContain("Give trade-offs.");
    // The app's rules come last and always include honesty.
    expect(full.endsWith("Be honest: say when you are not sure, and do not make up facts, names or numbers.")).toBe(true);

    const plain = buildSystemPrompt({ persona: coach, background: "  ", goal: "" });
    expect(plain).not.toContain("learner says");
    expect(plain).not.toContain("goal");
  });

  it("teaching blocks (12 Dec): every prompt allows blocks; Exam coach asks only after teaching; branches add no quizzes", () => {
    for (const persona of BUILT_IN_PERSONAS) {
      for (const branch of [false, true]) {
        const prompt = buildSystemPrompt({ persona, branch });
        expect(prompt).toContain("fenced code blocks as designed parts: keyidea, steps, example, watchout, check and picture");
        expect(prompt).toContain("Write any practice question as a check block.");
        expect(prompt.includes("Do not add practice questions, quizzes or study tips here unless the learner asks for them.")).toBe(branch);
      }
    }
    expect(coach.how).toContain("End with one practice question only when the answer taught a topic. Do not add one to a study plan");
    expect(coach.how).not.toContain("End with one practice question, and give its answer only after the learner replies.");
    expect(coach.how).toContain("not under a separate Tips heading");
  });

  it("starts a chat with your last persona; a new pick becomes the last one", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const first = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    expect(first.conversation).toMatchObject({ personaId: "teacher", goal: null, useBackground: true });

    const picked = await app.inject({ method: "POST", url: "/api/conversations",
      payload: { personaId: "exam-coach", goal: "AWS exam", useBackground: false } });
    expect(picked.statusCode).toBe(201);
    expect(picked.json().conversation).toMatchObject({ personaId: "exam-coach", goal: "AWS exam", useBackground: false });

    const next = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    expect(next.conversation.personaId).toBe("exam-coach");
    expect((await app.inject({ method: "GET", url: "/api/profile" })).json().lastPersonaId).toBe("exam-coach");

    const bad = await app.inject({ method: "POST", url: "/api/conversations", payload: { personaId: "nobody" } });
    expect(bad.statusCode).toBe(400);
  });

  it("sends persona, background and goal; a branch uses its chat's persona", async () => {
    const { provider, systems } = recording();
    const app = buildApp({ provider, store });
    await app.inject({ method: "PUT", url: "/api/profile/background", payload: { background: "Senior SDET" } });
    const { conversation, mainThread } = (await app.inject({ method: "POST", url: "/api/conversations",
      payload: { personaId: "interviewer", goal: "job interview" } })).json();

    const res = await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is RAG" } });
    expect(parseEvents(res.payload).at(-1)).toMatchObject({ type: "done", message: { personaId: "interviewer" } });
    expect(systems[0]).toContain("You are a technical interviewer");
    expect(systems[0]).toContain('"Senior SDET"');
    expect(systems[0]).toContain('"job interview"');

    // Background switched off: not sent.
    await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { useBackground: false, goal: "" } });
    const answer = (await store.listMessages(mainThread.id))[1]!;
    const branch = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json().thread;
    await app.inject({ method: "POST", url: `/api/threads/${branch.id}/messages`, payload: { content: "why?" } });
    expect(systems[1]).toContain("You are a technical interviewer");
    expect(systems[1]).toContain("This is a side question");
    expect(systems[1]).not.toContain("Senior SDET");
    expect(systems[1]).not.toContain("goal");
  });

  it("changes persona mid-chat; each answer keeps who gave it", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { conversation, mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "one" } });
    const changed = await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { personaId: "senior-engineer" } });
    expect(changed.json().conversation.personaId).toBe("senior-engineer");
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "two" } });
    const answers = (await store.listMessages(mainThread.id)).filter((m) => m.role === "assistant");
    expect(answers.map((m) => m.personaId)).toEqual(["teacher", "senior-engineer"]);
    expect((await app.inject({ method: "PATCH", url: `/api/conversations/${conversation.id}`, payload: { personaId: "x" } })).statusCode).toBe(400);
  });

  it("saves, edits and deletes your own personas; chats using one go back to the default", async () => {
    const { provider, systems } = recording();
    const app = buildApp({ provider, store });
    const made = await app.inject({ method: "POST", url: "/api/personas",
      payload: { name: "Principal Automation Architect", role: "a principal automation architect", how: "Give trade-offs." } });
    expect(made.statusCode).toBe(201);
    const persona = made.json().persona;
    expect(persona).toMatchObject({ emoji: "✨", builtIn: false, blurb: "Give trade-offs." });
    expect((await app.inject({ method: "POST", url: "/api/personas", payload: { name: "", role: "x", how: "" } })).statusCode).toBe(400);

    const edited = await app.inject({ method: "PATCH", url: `/api/personas/${persona.id}`,
      payload: { name: "Architect", emoji: "🏛", role: "a principal automation architect", how: "Name the risks." } });
    expect(edited.json().persona).toMatchObject({ name: "Architect", emoji: "🏛" });
    expect((await app.inject({ method: "PATCH", url: "/api/personas/teacher", payload: { name: "x", role: "x", how: "" } })).statusCode).toBe(404);

    const { conversation, mainThread } = (await app.inject({ method: "POST", url: "/api/conversations", payload: { personaId: persona.id } })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is a test pyramid" } });
    expect(systems[0]).toContain("You are a principal automation architect, helping one learner study.");
    expect(systems[0]).toContain("Name the risks.");

    const profile = (await app.inject({ method: "GET", url: "/api/profile" })).json();
    expect(profile.personas.map((p: { name: string }) => p.name)).toEqual(["Architect"]);
    expect(profile.lastPersonaId).toBe(persona.id);

    expect((await app.inject({ method: "DELETE", url: `/api/personas/${persona.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: `/api/personas/${persona.id}` })).statusCode).toBe(404);
    const after = (await app.inject({ method: "GET", url: `/api/conversations/${conversation.id}` })).json();
    expect(after.conversation.personaId).toBe("teacher");
    // The old answer still says who gave it.
    expect(after.messages[1].personaId).toBe(persona.id);
    expect((await app.inject({ method: "GET", url: "/api/profile" })).json().lastPersonaId).toBe("teacher");
  });

  it("keeps your background within 600 characters", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    expect((await app.inject({ method: "PUT", url: "/api/profile/background", payload: { background: "x".repeat(601) } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/profile/background", payload: { background: "  Senior SDET  " } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/profile" })).json().background).toBe("Senior SDET");
  });
});

describe("pictures, colours and icons (12 Dec)", () => {
  it("tells Claude about picture blocks, colour by meaning and the icons, in every prompt", () => {
    for (const prompt of [SYSTEM_PROMPT, buildSystemPrompt({ persona: BUILT_IN_PERSONAS[0]!, background: "QA lead", goal: "Pass the exam" })]) {
      expect(prompt).toContain("layout: steps");
      expect(prompt).toContain(":::problem");
      expect(prompt).toContain("st:server");
      expect(prompt).toContain(`Icons only from this list: ${ICON_NAMES}.`);
    }
  });

  it("the icon list Claude sees matches the icons the app ships", () => {
    const shipped = JSON.parse(readFileSync(new URL("../../web/src/icons.json", import.meta.url), "utf8")) as { icons: Record<string, unknown> };
    expect(ICON_NAMES.split(", ")).toEqual(Object.keys(shipped.icons));
  });
});

describe("answer versions quick wins (13 Dec)", () => {
  async function twoVersions(app: ReturnType<typeof buildApp>) {
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { content: "what is RAG" } });
    const [q, a] = await store.listMessages(mainThread.id);
    return { mainThread, q: q!, a: a! };
  }
  const branchOn = async (app: ReturnType<typeof buildApp>, threadId: string, messageId: string, quote: string, start = 0) =>
    (await app.inject({ method: "POST", url: `/api/threads/${threadId}/branches`,
      payload: { messageId, start, end: start + quote.length, quote, versionNo: 99 } })).json().thread;

  it("a side chat remembers its version and sends that one to Claude, even when another is shown", async () => {
    const provider = new RecordingProvider();
    const app = buildApp({ provider, store });
    const { mainThread, q, a } = await twoVersions(app);
    const side = await branchOn(app, mainThread.id, a.id, "Fake answer");
    expect(side.anchor.versionNo).toBe(1); // the server sets it, whatever the browser sends
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id, how: "detail" } });
    expect((await store.getMessage(a.id))!.content).toContain("more detail");

    await app.inject({ method: "POST", url: `/api/threads/${side.id}/messages`, payload: { content: "why?" } });
    const sent = JSON.stringify(provider.seen.at(-1)!.turns);
    expect(sent).toContain("Fake answer to: what is RAG");
    expect(sent).not.toContain("more detail");

    const detail = (await app.inject({ method: "GET", url: `/api/threads/${side.id}` })).json();
    expect(detail.source).toEqual({ messageId: a.id, threadId: mainThread.id, started: 1, shown: 2, exists: true });
    await app.inject({ method: "POST", url: `/api/messages/${a.id}/show`, payload: { n: 1 } });
    expect((await app.inject({ method: "GET", url: `/api/threads/${side.id}` })).json().source).toBeNull();
  });

  it("deletes a version: hidden or shown (the newest left shows); numbers don't shift; never the only one", async () => {
    const app = buildApp({ provider: new FakeProvider(), store });
    const { mainThread, q, a } = await twoVersions(app);
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id } });
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id, how: "example" } });
    expect((await store.getMessage(a.id))!.version).toEqual({ n: 3, of: 3, ns: [1, 2, 3] });

    const hidden = await app.inject({ method: "DELETE", url: `/api/messages/${a.id}/versions/2` });
    expect(hidden.json().message.version).toEqual({ n: 3, of: 2, ns: [1, 3] });
    const shown = await app.inject({ method: "DELETE", url: `/api/messages/${a.id}/versions/3` });
    expect(shown.json().message).toMatchObject({ content: "Fake answer to: what is RAG" });
    expect(shown.json().message.version).toBeUndefined(); // one version left: no versions row
    expect((await app.inject({ method: "DELETE", url: `/api/messages/${a.id}/versions/1` })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: `/api/messages/${a.id}/versions/2` })).statusCode).toBe(404);
    expect((await store.listMessages(mainThread.id)).map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("a side chat on a deleted version stays, uses the shown version, and says so", async () => {
    const provider = new RecordingProvider();
    const app = buildApp({ provider, store });
    const { mainThread, q, a } = await twoVersions(app);
    const side = await branchOn(app, mainThread.id, a.id, "Fake answer");
    await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/messages`, payload: { redoMessageId: q.id, how: "detail" } });
    await app.inject({ method: "DELETE", url: `/api/messages/${a.id}/versions/1` });
    const detail = (await app.inject({ method: "GET", url: `/api/threads/${side.id}` })).json();
    expect(detail.thread.id).toBe(side.id);
    expect(detail.source).toMatchObject({ started: 1, shown: 2, exists: false });
    await app.inject({ method: "POST", url: `/api/threads/${side.id}/messages`, payload: { content: "why?" } });
    expect(JSON.stringify(provider.seen.at(-1)!.turns)).toContain("more detail");
  });
});
