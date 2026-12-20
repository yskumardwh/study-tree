import { rmSync } from "node:fs";
import { StreamEvent } from "@study-tree/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { claimPages, summaryOf } from "./my-answer-routes.ts";
import { FakeProvider } from "./provider.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "./searchFixture.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * R2 Check my answer (19 Dec): the switch and the route, with the fake models. The fake splits the answer into its
 * sentences; "[contradicts]" contradicts and "[outside]" is not in the book; the rest is supported by its first page.
 */

let db: Db;
let library: Library;
let app: ReturnType<typeof buildApp>;
beforeEach(async () => {
  db = await openDb("memory");
  library = new Library(db, materialDirFrom({}, "memory"));
  app = buildApp({ provider: new FakeProvider(), store: new Store(db), library });
});
afterEach(async () => {
  await library.idle();
  await app.close();
  await db.close();
  rmSync(library.dir, { recursive: true, force: true });
});

/** A topic chat on the fixture heart book. */
async function topicChat() {
  const subject = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Physiology", examKind: "university" } })).json().subject;
  const added = await app.inject({
    method: "POST", url: `/api/subjects/${subject.id}/materials?file=Heart.pdf&name=Heart`,
    headers: { "content-type": "application/pdf" }, payload: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]),
  });
  await library.settled(added.json().material.id);
  await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/syllabus`, payload: { text: "Unit 1 The heart\nThe conduction system" } });
  const linked = (await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/link` })).json().subject;
  const chat = (await app.inject({ method: "POST", url: `/api/topics/${linked.topics[0].id}/teach` })).json();
  return { threadId: chat.mainThread.id as string, conversationId: chat.conversation.id as string };
}

const check = async (threadId: string, myAnswer: { question: string; answer: string }) => {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/check-answer`, payload: { myAnswer } });
  const events = res.statusCode === 200
    ? res.payload.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => StreamEvent.parse(JSON.parse(c.slice(6))))
    : [];
  return { res, events };
};
const ANSWER = "The sinoatrial node is the natural pacemaker of the heart. The heart rate is set by the bundle of His [contradicts]. Pacemaker cells were found in 1907 [outside].";

describe("R2 Check my answer", () => {
  it("is off until switched on, and the switch is saved", async () => {
    const { threadId } = await topicChat();
    expect((await app.inject({ method: "GET", url: "/api/check-my-answer" })).json()).toEqual({ on: false });
    const off = await check(threadId, { question: "The conduction system", answer: ANSWER });
    expect(off.res.statusCode).toBe(409);
    expect(off.res.json().error).toContain("Turn it on in My books");
    expect((await app.inject({ method: "PUT", url: "/api/check-my-answer", payload: { on: true } })).json()).toEqual({ on: true });
    expect((await app.inject({ method: "GET", url: "/api/check-my-answer" })).json()).toEqual({ on: true });
  });

  it("saves the answer as your message and the check as the reply, with steps on the way", async () => {
    const { threadId, conversationId } = await topicChat();
    await app.inject({ method: "PUT", url: "/api/check-my-answer", payload: { on: true } });
    const { events } = await check(threadId, { question: "The conduction system", answer: ANSWER });
    expect(events[0]!.type).toBe("user");
    expect(events.at(-1)!.type).toBe("done");
    expect(events.slice(1, -1).every((e) => e.type === "step")).toBe(true);
    const user = events[0]!;
    expect(user.type === "user" && user.message.content).toBe(`Check my answer: The conduction system\n\n${ANSWER}`);
    const steps = events.filter((e) => e.type === "step").map((e) => (e.type === "step" ? e.text : ""));
    expect(steps).toContain("Found 3 points in your answer");
    expect(steps).toContain("Finding your points in the book… 3 of 3");
    const done = events.at(-1)!;
    if (done.type !== "done") throw new Error("no done");
    expect(done.message.content).toBe("Checked 3 points against your books: 1 supported, 1 not in your book, 1 contradict your book.");
    const r = done.message.contextInfo!.myAnswer!;
    expect(r).toMatchObject({ status: "done", question: "The conduction system" });
    expect(r.claims.map((c) => c.verdict)).toEqual(["supported", "contradicts", "not in book"]);
    expect(r.claims[0]!.page?.label).toMatch(/^Heart (PDF )?p\. \d+$/);
    expect(r.shape[0]).toContain("university");
    // Both stay in the chat.
    const saved = (await app.inject({ method: "GET", url: `/api/conversations/${conversationId}` })).json().messages;
    expect(saved.at(-1).contextInfo.myAnswer.claims).toHaveLength(3);
  });

  it("refuses an empty answer, and works only in a chat that studies from your books", async () => {
    const { threadId } = await topicChat();
    await app.inject({ method: "PUT", url: "/api/check-my-answer", payload: { on: true } });
    expect((await check(threadId, { question: "q", answer: "short" })).res.json().error).toBe("Write a little more: at least a sentence or two.");
    const plain = (await app.inject({ method: "POST", url: "/api/conversations", payload: {} })).json();
    const r = await check(plain.mainThread.id, { question: "q", answer: ANSWER });
    expect(r.res.statusCode).toBe(400);
    expect(r.res.json().error).toBe("Check my answer works in a chat that studies from your books.");
  });

  it("a failed check ends with a plain error and no reply", async () => {
    const { threadId } = await topicChat();
    await app.inject({ method: "PUT", url: "/api/check-my-answer", payload: { on: true } });
    const { events } = await check(threadId, { question: "q", answer: "The heart beats. [split-fails]" });
    expect(events.at(-1)).toEqual({ type: "error", error: "Couldn't check your answer just now. Try again.", message: null });
  });
});

describe("R2 small pieces", () => {
  const page = (n: number, text: string) => ({ label: `B p. ${n}`, materialId: "m", pdfPage: n, printedPage: n, bookName: "B", text });
  it("a claim's pages: the topic's pages that share its words first, then search, no repeats, at most 3", () => {
    const topic = [page(1, "the heart has four chambers"), page(2, "kidney nephrons filter blood")];
    const searched = [page(1, "the heart has four chambers"), page(7, "x"), page(8, "y"), page(9, "z")];
    expect(claimPages(topic, searched, "The heart has four chambers").map((p) => p.pdfPage)).toEqual([1, 7, 8]);
  });
  it("the reply's one-line summary", () => {
    expect(summaryOf([], "no claims")).toContain("no facts to check");
    expect(summaryOf([{ verdict: "not in book" }], "not covered")).toContain("don't seem to cover");
  });
});
