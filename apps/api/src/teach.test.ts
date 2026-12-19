import { rmSync } from "node:fs";
import { StreamEvent, type Message } from "@study-tree/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { BOOK_RULES, pageLabel } from "./book.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider, type ChatContext } from "./provider.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "./searchFixture.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * Phase 1a slice 4 (16 Dec): teaching from the student's books. The fake provider stands in for Claude: it cites the
 * page labels it is given, says "Not in your material" when it gets none, and reports "fake-fast" on the fast model.
 */

/** The fake provider, recording what each answer was sent. */
class Recording extends FakeProvider {
  sent: ChatContext[] = [];
  override streamAnswer(context: ChatContext, signal: AbortSignal) {
    this.sent.push(context);
    return super.streamAnswer(context, signal);
  }
}

const SYLLABUS = ["Unit 1 The heart", "Cardiac muscle and intercalated discs", "Stroke volume", "Heart sounds and murmurs", "Unit 2 Kidney", "Glomerular filtration"].join("\n");

let db: Db;
let library: Library;
let provider: Recording;
let app: ReturnType<typeof buildApp>;
beforeEach(async () => {
  db = await openDb("memory");
  library = new Library(db, materialDirFrom({}, "memory"));
  provider = new Recording();
  app = buildApp({ provider, store: new Store(db), library });
});
afterEach(async () => {
  await library.idle();
  await app.close();
  await db.close();
  rmSync(library.dir, { recursive: true, force: true });
});

/** A subject with the answer-key book, a syllabus, and topics linked to pages. */
async function studied() {
  const subject = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Physiology", examKind: "university" } })).json().subject;
  const added = await app.inject({
    method: "POST", url: `/api/subjects/${subject.id}/materials?file=Heart.pdf&name=Heart`,
    headers: { "content-type": "application/pdf" }, payload: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]),
  });
  await library.settled(added.json().material.id);
  await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/syllabus`, payload: { text: SYLLABUS } });
  const linked = (await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/link` })).json().subject;
  const topic = (title: string) => linked.topics.find((t: { title: string }) => t.title === title) as { id: string; pages: { pdfPage: number }[] };
  return { subjectId: subject.id as string, materialId: added.json().material.id as string, topic };
}

async function teach(topicId: string) {
  const res = await app.inject({ method: "POST", url: `/api/topics/${topicId}/teach` });
  expect(res.statusCode).toBe(201);
  return res.json() as { conversation: { id: string; title: string; subjectId: string; topicId: string }; mainThread: { id: string }; question: string };
}

/** Ask in a thread; the finished answer. */
async function ask(threadId: string, payload: object): Promise<Message> {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload });
  const events = res.payload.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => StreamEvent.parse(JSON.parse(c.slice(6))));
  const done = events.find((e) => e.type === "done");
  if (!done || done.type !== "done") throw new Error(`No answer: ${res.payload.slice(0, 300)}`);
  return done.message;
}

const topicStatus = async (title: string) =>
  ((await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0].topics as { title: string; status: string }[]).find((t) => t.title === title)!.status;

describe("Teach me this topic", () => {
  it("makes a chat for the topic, teaches from its pages on the main model, cites them, and marks the topic taught", async () => {
    const { topic, subjectId, materialId } = await studied();
    const stroke = topic("Stroke volume");
    // The fake linker also links the cardiac cycle page, which mentions volume.
    expect(stroke.pages.map((p) => p.pdfPage)).toEqual([4, 6, 7]);
    const chat = await teach(stroke.id);
    expect(chat.conversation).toMatchObject({ title: "Stroke volume", subjectId, topicId: stroke.id, topic: "Physiology", topicSource: "user" });
    expect(chat.question).toBe("Teach me: Stroke volume");
    expect(await topicStatus("Stroke volume")).toBe("not_started");

    const answer = await ask(chat.mainThread.id, { content: chat.question });
    expect(answer.model).toBe("fake");
    expect(answer.contextInfo?.book).toEqual({
      subjectId, how: "topic", tier: "main",
      pages: [
        { label: "Heart PDF p. 4", materialId, pdfPage: 4, printedPage: null, bookName: "Heart" },
        { label: "Heart PDF p. 6", materialId, pdfPage: 6, printedPage: null, bookName: "Heart" },
        { label: "Heart PDF p. 7", materialId, pdfPage: 7, printedPage: null, bookName: "Heart" },
      ],
    });
    expect(answer.content).toContain("From your books: [Heart PDF p. 4] [Heart PDF p. 6] [Heart PDF p. 7].");
    // What Claude got: the book rules, the topic, and the pages' text under their labels.
    const sent = provider.sent.at(-1)!;
    expect(sent.tier).toBe("main");
    expect(sent.system).toContain(BOOK_RULES);
    expect(sent.system).toContain("Earlier answers in this chat may cite pages that are not in the list below");
    expect(sent.system).toContain("Subject: Physiology. Syllabus topic: Stroke volume.");
    expect(sent.system).toContain("[Heart PDF p. 6]\nCardiac Output\nStroke volume is the volume of blood ejected");
    expect(await topicStatus("Stroke volume")).toBe("taught");
  });

  it("uses the book's page numbers in labels once they are set", async () => {
    const { topic, materialId } = await studied();
    await app.inject({ method: "PUT", url: `/api/materials/${materialId}/page-numbers`, payload: { pdfPage: 1, printedPage: 801 } });
    const chat = await teach(topic("Stroke volume").id);
    const answer = await ask(chat.mainThread.id, { content: chat.question });
    expect(answer.contextInfo?.book?.pages.map((p) => p.label)).toEqual(["Heart p. 804", "Heart p. 806", "Heart p. 807"]);
  });

  it("a topic with no linked pages is taught from the best pages for its name", async () => {
    const { topic } = await studied();
    const sounds = topic("Heart sounds and murmurs");
    await app.inject({ method: "PUT", url: `/api/topics/${sounds.id}/pages`, payload: { pages: [] } });
    const chat = await teach(sounds.id);
    const answer = await ask(chat.mainThread.id, { content: chat.question });
    expect(answer.contextInfo?.book?.pages[0]?.pdfPage).toBe(5);
  });

  it("a topic the books don't cover says so", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Glomerular filtration").id);
    const answer = await ask(chat.mainThread.id, { content: chat.question });
    expect(answer.contextInfo?.book?.pages).toEqual([]);
    expect(answer.content).toContain("Not in your material.");
    expect(provider.sent.at(-1)!.system).toContain("No pages from the learner's books were found");
  });

  it("refuses a topic that is not there", async () => {
    expect((await app.inject({ method: "POST", url: "/api/topics/missing/teach" })).statusCode).toBe(404);
  });
});

describe("follow-up questions and Explain better", () => {
  it("a follow-up is searched afresh and answered on the fast model from the best pages", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    await ask(chat.mainThread.id, { content: chat.question });
    const answer = await ask(chat.mainThread.id, { content: "What makes the heartbeat start on its own?" });
    expect(answer.model).toBe("fake-fast");
    expect(answer.contextInfo?.book).toMatchObject({ how: "search", tier: "fast", terms: ["sinoatrial node", "pacemaker cells", "autorhythmicity"] });
    expect(answer.contextInfo?.book?.pages[0]?.pdfPage).toBe(2);
    expect(answer.contextInfo!.book!.pages.length).toBeLessThanOrEqual(4);
    expect(provider.sent.at(-1)!.tier).toBe("fast");
  });

  it("Explain better answers again on the main model from the same pages, keeping the first answer as a version", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    await ask(chat.mainThread.id, { content: chat.question });
    const quick = await ask(chat.mainThread.id, { content: "What is the dicrotic notch?" });
    const question = (await new Store(db).listMessages(chat.mainThread.id)).filter((m) => m.role === "user").at(-1)!;
    const better = await ask(chat.mainThread.id, { redoMessageId: question.id, better: true });
    expect(better.model).toBe("fake");
    expect(better.contextInfo?.book).toMatchObject({ how: "better", tier: "main" });
    expect(better.contextInfo?.book?.pages).toEqual(quick.contextInfo?.book?.pages);
    expect(better.version).toMatchObject({ n: 2, of: 2 });
  });

  it("if the textbook terms call fails, the question's own words still find the pages", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    await ask(chat.mainThread.id, { content: chat.question });
    const answer = await ask(chat.mainThread.id, { content: "dicrotic notch [terms-fails]" });
    expect(answer.contextInfo?.book).toMatchObject({ how: "search", terms: [] });
    expect(answer.contextInfo?.book?.pages[0]?.pdfPage).toBe(4);
  });

  it("a book chat never searches the web; a plain chat is unchanged", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    const switched = await app.inject({ method: "PATCH", url: `/api/conversations/${chat.conversation.id}`, payload: { webSearch: true } });
    expect(switched.statusCode).toBe(200);
    await ask(chat.mainThread.id, { content: "What is stroke volume? [search]" });
    expect(provider.sent.at(-1)!.webSearch).toBeUndefined();

    const plain = (await app.inject({ method: "POST", url: "/api/conversations" })).json();
    const answer = await ask(plain.mainThread.id, { content: "What is stroke volume?" });
    expect(answer.contextInfo?.book).toBeUndefined();
    expect(answer.model).toBe("fake");
    expect(provider.sent.at(-1)!.system).not.toContain(BOOK_RULES);
  });

  it("removing the subject keeps the chat, no longer linked", async () => {
    const { topic, subjectId } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    await app.inject({ method: "DELETE", url: `/api/subjects/${subjectId}` });
    const after = (await app.inject({ method: "GET", url: `/api/conversations/${chat.conversation.id}` })).json().conversation;
    expect(after).toMatchObject({ title: "Stroke volume", subjectId: null, topicId: null });
    const answer = await ask(chat.mainThread.id, { content: "Teach me: Stroke volume" });
    expect(answer.contextInfo?.book).toBeUndefined();
  });

  it("labels are the book's short name and page; two pages never share a label", () => {
    expect(pageLabel("Guyton and Hall Textbook of Medical Physiology", 230, 217)).toBe("Guyton and Hall Textbook o… p. 217");
    expect(pageLabel("Heart", 4, null)).toBe("Heart PDF p. 4");
  });
});

describe("answer check (19 Dec)", () => {
  /** Ask, and every event of the stream. */
  async function askAll(threadId: string, payload: object): Promise<StreamEvent[]> {
    const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload });
    return res.payload.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => StreamEvent.parse(JSON.parse(c.slice(6))));
  }

  it("a lesson is checked after it finishes: 'checking' with the answer, then the check as the last event, saved", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    const events = await askAll(chat.mainThread.id, { content: chat.question });
    const done = events.find((e) => e.type === "done");
    const check = events.at(-1);
    expect(done?.type === "done" && done.message.contextInfo?.answerCheck).toEqual({ status: "checking", marks: [] });
    expect(check?.type).toBe("check");
    if (check?.type !== "check") return;
    expect(check.message.contextInfo?.answerCheck).toMatchObject({ status: "done", marks: [], verdicts: [{ n: 1, verdict: "yes" }] });
    const stored = await new Store(db).getMessage(check.message.id);
    expect(stored?.contextInfo?.answerCheck?.status).toBe("done");
    expect(stored?.content).toBe(done?.type === "done" ? done.message.content : "");
  });

  it("a sentence the check says 'no' to is marked, with the reason", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    const check = (await askAll(chat.mainThread.id, { content: "Teach me: Stroke volume [check-no] please" })).at(-1);
    expect(check?.type === "check" && check.message.contextInfo?.answerCheck?.marks).toEqual([
      expect.objectContaining({ by: "check", why: "The cited page doesn't say this.", sentence: expect.stringContaining("[check-no]") }),
    ]);
  });

  it("a failed check shows nothing and leaves the answer as it was", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    const events = await askAll(chat.mainThread.id, { content: "Teach me: Stroke volume [check-fails] please" });
    const check = events.at(-1);
    expect(check?.type === "check" && check.message.contextInfo?.answerCheck).toEqual({ status: "failed", marks: [] });
    expect(check?.type === "check" && check.message.content).toContain("From your books:");
  });

  it("follow-up questions (Haiku answers) are not checked", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    await ask(chat.mainThread.id, { content: chat.question });
    const events = await askAll(chat.mainThread.id, { content: "What makes the heartbeat start on its own?" });
    expect(events.at(-1)?.type).toBe("done");
    const done = events.at(-1);
    expect(done?.type === "done" && done.message.contextInfo?.answerCheck).toBeUndefined();
  });

  it("Explain better checks the new version; the first answer keeps its own check", async () => {
    const { topic } = await studied();
    const chat = await teach(topic("Stroke volume").id);
    await askAll(chat.mainThread.id, { content: chat.question });
    const question = (await new Store(db).listMessages(chat.mainThread.id)).find((m) => m.role === "user")!;
    const events = await askAll(chat.mainThread.id, { redoMessageId: question.id, better: true });
    const check = events.at(-1);
    expect(check?.type === "check" && check.message.contextInfo?.book?.how).toBe("better");
    expect(check?.type === "check" && check.message.contextInfo?.answerCheck?.status).toBe("done");
  });
});
