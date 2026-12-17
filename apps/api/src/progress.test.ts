import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECKS_TO_PASS, StreamEvent, type Message } from "@study-tree/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider, type ChatContext } from "./provider.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "./searchFixture.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * Phase 1a slice 5 (16 Dec): exam practice shaped by the subject's exam, and topic progress
 * (taught, checked, revised) that only moves forward and survives a restart. Fake provider only.
 */

class Recording extends FakeProvider {
  sent: ChatContext[] = [];
  override streamAnswer(context: ChatContext, signal: AbortSignal) {
    this.sent.push(context);
    return super.streamAnswer(context, signal);
  }
}

let db: Db;
let library: Library;
let provider: Recording;
let app: ReturnType<typeof buildApp>;
let dataDir: string | null = null;

async function start(dir = "memory") {
  db = await openDb(dir);
  library = new Library(db, materialDirFrom({}, "memory"));
  provider = new Recording();
  app = buildApp({ provider, store: new Store(db), library });
}
async function stop() {
  await library.idle();
  await app.close();
  await db.close();
  rmSync(library.dir, { recursive: true, force: true });
}
afterEach(async () => {
  await stop();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
});

/** A subject of the given exam type with the answer-key book and a linked syllabus. */
async function subjectOf(exam: { examKind: "university" | "competitive"; examName?: string; numericals?: boolean }) {
  const subject = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Physiology", ...exam } })).json().subject;
  const added = await app.inject({
    method: "POST", url: `/api/subjects/${subject.id}/materials?file=Heart.pdf&name=Heart`,
    headers: { "content-type": "application/pdf" }, payload: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]),
  });
  await library.settled(added.json().material.id);
  await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/syllabus`, payload: { text: "Stroke volume\nHeart sounds and murmurs" } });
  const linked = (await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/link` })).json().subject;
  return { subjectId: subject.id as string, topicId: linked.topics[0].id as string };
}

async function teachChat(topicId: string) {
  return (await app.inject({ method: "POST", url: `/api/topics/${topicId}/teach` })).json() as { conversation: { id: string }; mainThread: { id: string }; question: string };
}

async function ask(threadId: string, payload: object): Promise<Message> {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload });
  const done = res.payload.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => StreamEvent.parse(JSON.parse(c.slice(6)))).find((e) => e.type === "done");
  if (!done || done.type !== "done") throw new Error(`No answer: ${res.payload.slice(0, 300)}`);
  return done.message;
}

const statusOf = async (topicId: string) =>
  ((await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0].topics as { id: string; status: string; checksRight: number }[]).find((t) => t.id === topicId)!;

describe("exam practice", () => {
  it("university: model 10-mark and 5-mark answers from the topic's pages, on the main model", async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "university", examName: "First MBBS" });
    const chat = await teachChat(topicId);
    await ask(chat.mainThread.id, { content: chat.question });
    const answer = await ask(chat.mainThread.id, { content: "Exam practice: Stroke volume", exam: true });
    expect(answer.model).toBe("fake");
    expect(answer.contextInfo?.book).toMatchObject({ how: "exam", tier: "main" });
    expect(answer.contextInfo?.book?.pages.map((p) => p.pdfPage)).toEqual([4, 6, 7]);
    expect(answer.content).toContain("## 10-mark answer");
    expect(answer.content).toContain("## 5-mark answer");
    expect(answer.content).not.toContain("```check");
    const sent = provider.sent.at(-1)!;
    expect(sent.system).toContain("exam practice for a university written exam (First MBBS)");
    expect(sent.system).not.toContain("Worked problems");
  });

  it("competitive: multiple-choice check blocks, each reason citing a page", async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "competitive", examName: "NEET PG" });
    const chat = await teachChat(topicId);
    const answer = await ask(chat.mainThread.id, { content: "Exam practice: Stroke volume", exam: true });
    expect(answer.content.match(/```check/g)).toHaveLength(2);
    expect(answer.content).toContain("Why: Fake reason [Heart PDF p. 4].");
    expect(provider.sent.at(-1)!.system).toContain("competitive multiple-choice exam (NEET PG)");
    expect(provider.sent.at(-1)!.system).toContain("The limit of three blocks an answer does not apply to exam practice.");
  });

  it("numerical subjects add worked problems; Answer again stays exam practice", async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "university", numericals: true });
    const chat = await teachChat(topicId);
    const first = await ask(chat.mainThread.id, { content: "Exam practice: Stroke volume", exam: true });
    expect(first.content).toContain("## Worked problems");
    expect(provider.sent.at(-1)!.system).toContain("work 2 numerical problems");
    const question = (await new Store(db).listMessages(chat.mainThread.id)).filter((m) => m.role === "user").at(-1)!;
    const again = await ask(chat.mainThread.id, { redoMessageId: question.id });
    expect(again.contextInfo?.book?.how).toBe("exam");
    expect(again.content).toContain("## Worked problems");
  });

  it("outside a topic, exam practice uses the best pages for the question", async () => {
    await start();
    await subjectOf({ examKind: "university" });
    const store = new Store(db);
    const subjectId = (await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0].id;
    const { mainThread } = await store.createConversation({ subjectId, title: "Physiology" });
    const answer = await ask(mainThread.id, { content: "Exam practice: the dicrotic notch", exam: true });
    expect(answer.contextInfo?.book).toMatchObject({ how: "exam", tier: "main" });
    expect(answer.contextInfo?.book?.pages[0]?.pdfPage).toBe(4);
  });
});

describe("topic progress", () => {
  it(`is checked after ${CHECKS_TO_PASS} right Check yourself answers; wrong ones don't count`, async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "competitive" });
    const check = (right: boolean) => app.inject({ method: "POST", url: `/api/topics/${topicId}/check`, payload: { right } });
    expect((await check(true)).json()).toEqual({ status: "not_started", checksRight: 1 });
    expect((await check(false)).json()).toEqual({ status: "not_started", checksRight: 1 });
    await check(true);
    expect((await check(true)).json()).toEqual({ status: "checked", checksRight: 3 });
    expect(await statusOf(topicId)).toMatchObject({ status: "checked", checksRight: 3 });
    expect((await app.inject({ method: "POST", url: "/api/topics/missing/check", payload: { right: true } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/topics/${topicId}/check`, payload: {} })).statusCode).toBe(400);
  });

  it("never moves back: teaching a checked topic again leaves it checked", async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "university" });
    for (let i = 0; i < CHECKS_TO_PASS; i++) await app.inject({ method: "POST", url: `/api/topics/${topicId}/check`, payload: { right: true } });
    const chat = await teachChat(topicId);
    await ask(chat.mainThread.id, { content: chat.question });
    expect((await statusOf(topicId)).status).toBe("checked");
  });

  it("a passed side-chat quiz marks the topic checked; revising the side chat marks it revised", async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "university" });
    const chat = await teachChat(topicId);
    await ask(chat.mainThread.id, { content: chat.question });
    expect((await statusOf(topicId)).status).toBe("taught");
    const answer = (await new Store(db).listMessages(chat.mainThread.id))[1]!;
    const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${chat.mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json();
    await ask(thread.id, { content: "tell me more" });
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/key-points` });
    const { questions } = (await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz` })).json();
    // 1 of 3 right is not a pass.
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz/check`, payload: { items: [
      { question: questions[0], reply: "fake" }, { question: questions[1], reply: "" }, { question: questions[2], reply: "" },
    ] } });
    expect((await statusOf(topicId)).status).toBe("taught");
    // 2 of 3 right is.
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/quiz/check`, payload: { items: [
      { question: questions[0], reply: "fake" }, { question: questions[1], reply: "it was fake" }, { question: questions[2], reply: "" },
    ] } });
    expect((await statusOf(topicId)).status).toBe("checked");
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/revised` });
    expect((await statusOf(topicId)).status).toBe("revised");
  });

  it("a plain chat's quiz and revision touch no topic", async () => {
    await start();
    const { topicId } = await subjectOf({ examKind: "university" });
    const { mainThread } = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    await ask(mainThread.id, { content: "what is fake" });
    const answer = (await new Store(db).listMessages(mainThread.id))[1]!;
    const { thread } = (await app.inject({ method: "POST", url: `/api/threads/${mainThread.id}/branches`,
      payload: { messageId: answer.id, start: 0, end: 4, quote: "Fake" } })).json();
    await ask(thread.id, { content: "tell me more" });
    await app.inject({ method: "POST", url: `/api/threads/${thread.id}/revised` });
    expect((await statusOf(topicId)).status).toBe("not_started");
  });

  it("survives a restart", async () => {
    dataDir = mkdtempSync(join(tmpdir(), "study-tree-progress-"));
    await start(dataDir);
    const { topicId } = await subjectOf({ examKind: "university" });
    for (let i = 0; i < CHECKS_TO_PASS; i++) await app.inject({ method: "POST", url: `/api/topics/${topicId}/check`, payload: { right: true } });
    await stop();
    await start(dataDir);
    expect(await statusOf(topicId)).toMatchObject({ status: "checked", checksRight: CHECKS_TO_PASS });
  });
});
