import { rmSync } from "node:fs";
import { StreamEvent, type Message } from "@study-tree/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { WEAK_MATCH_NOTE, withBook } from "./book.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider, type ChatContext } from "./provider.ts";
import { FakeEmbedder, FakeReranker, type CallOptions, type Embedder, type InputKind, type Reranker } from "./retrieval/vectors.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "./searchFixture.ts";
import { fromBytes, meaningToolsFrom, smartRank, toBytes, type MeaningTools } from "./smart-search.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * Part B (19 Dec): smarter search in the app. The fake embedder and reranker are free stand-ins: they test the
 * plumbing (storage, merging, fallbacks, the setting), not search quality, which the RAG test set measured.
 */

class Recording extends FakeProvider {
  sent: ChatContext[] = [];
  termsAsked = 0;
  override async searchTerms(input: Parameters<FakeProvider["searchTerms"]>[0]) {
    this.termsAsked++;
    return super.searchTerms(input);
  }
  override streamAnswer(context: ChatContext, signal: AbortSignal) {
    this.sent.push(context);
    return super.streamAnswer(context, signal);
  }
}

/** An embedder that counts the texts it was sent, and can be made to fail or hang. */
class Counting implements Embedder {
  readonly model = "fake";
  readonly dims = 256;
  sent = 0;
  mode: "ok" | "fail" | "hang" = "ok";
  private readonly inner = new FakeEmbedder();
  async embed(texts: string[], kind: InputKind, opts: CallOptions = {}) {
    if (this.mode === "fail") throw new Error("Voyage error 500");
    if (this.mode === "hang") {
      await new Promise((_, reject) => opts.signal?.addEventListener("abort", () => reject(opts.signal!.reason)));
    }
    this.sent += texts.length;
    return this.inner.embed(texts);
  }
}

/**
 * Fixed similarities: pages and questions about the dicrotic notch point the same way (similarity 1); any other
 * question points away from every page (similarity 0), so it is a weak match.
 */
class Steering implements Embedder {
  readonly model = "steering";
  readonly dims = 3;
  async embed(texts: string[], kind: InputKind) {
    const one = (t: string) => (/dicrotic/i.test(t) ? [1, 0, 0] : kind === "document" ? [0, 1, 0] : [0, 0, 1]);
    return { vectors: texts.map((t) => Float32Array.from(one(t))), tokens: 0 };
  }
}

class FailingReranker implements Reranker {
  readonly model = "broken";
  async rerank(): Promise<never> {
    throw new Error("Voyage rerank error 500");
  }
}

let db: Db;
let library: Library;
let provider: Recording;
let app: ReturnType<typeof buildApp>;
let store: Store;
let embedder: Counting;
let tools: MeaningTools;
beforeEach(async () => {
  db = await openDb("memory");
  library = new Library(db, materialDirFrom({}, "memory"));
  provider = new Recording();
  embedder = new Counting();
  tools = { embedder, reranker: new FakeReranker() };
  library.useMeaning(tools);
  store = new Store(db);
  app = buildApp({ provider, store, library });
});
afterEach(async () => {
  await library.idle();
  await app.close();
  await db.close();
  rmSync(library.dir, { recursive: true, force: true });
});

async function subjectWithBook() {
  const subject = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Physiology", examKind: "university" } })).json().subject;
  const added = await addBook(subject.id, [...FIXTURE_PAGES, ...FIXTURE_REVIEW]);
  return { subjectId: subject.id as string, materialId: added };
}
async function addBook(subjectId: string, pages: string[][], name = "Heart"): Promise<string> {
  const res = await app.inject({
    method: "POST", url: `/api/subjects/${subjectId}/materials?file=${name}.pdf&name=${name}`,
    headers: { "content-type": "application/pdf" }, payload: makePdf(pages),
  });
  await library.settled(res.json().material.id);
  return res.json().material.id as string;
}
const smart = () => app.inject({ method: "GET", url: "/api/smart-search" });
const turn = (on: boolean) => app.inject({ method: "PUT", url: "/api/smart-search", payload: { on } });
const prepare = (subjectId: string) => app.inject({ method: "POST", url: `/api/subjects/${subjectId}/prepare-search` });

async function ask(threadId: string, payload: object): Promise<Message> {
  const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload });
  const events = res.payload.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => StreamEvent.parse(JSON.parse(c.slice(6))));
  const done = events.find((e) => e.type === "done");
  if (!done || done.type !== "done") throw new Error(`No answer: ${res.payload.slice(0, 300)}`);
  return done.message;
}
async function chatIn(subjectId: string): Promise<string> {
  // A chat about the subject with no syllabus topic: every question is searched for.
  const created = await store.createConversation({ subjectId, title: "Questions", topic: "Physiology" });
  return created.mainThread.id;
}

describe("vectors and the merge", () => {
  it("a vector survives the trip through the database's bytes", () => {
    const v = Float32Array.from([0.25, -1.5, 3e-7, 0]);
    expect([...fromBytes(toBytes(v))]).toEqual([...v]);
    expect([...fromBytes(toBytes(v.subarray(1, 3)))]).toEqual([-1.5, Float32Array.from([3e-7])[0]]);
  });

  it("merges word and meaning hits, then lets the reranker order them", async () => {
    const pages: Record<string, string> = { a: "stroke volume end diastolic volume", b: "heart sounds murmurs", c: "dicrotic notch aortic valve" };
    const vectors = await Promise.all(Object.entries(pages).map(async ([item, text]) => ({ item, vector: (await new FakeEmbedder().embed([text])).vectors[0]! })));
    const r = await smartRank({
      question: "dicrotic notch", wordHits: [{ ref: "a", score: 20 }, { ref: "c", score: 18 }], vectors,
      textOf: (ref) => pages[ref]!, tools: { embedder: new FakeEmbedder(), reranker: new FakeReranker() }, limit: 2,
    });
    expect(r.refs[0]).toBe("c");
    expect(r.refs).toHaveLength(2);
    expect(r.reranked).toBe(true);
    expect(r.weak).toBe(false);
  });

  it("a failed reranker keeps the merged order; weak when meaning and words are both low", async () => {
    const vectors = [{ item: "a", vector: (await new FakeEmbedder().embed(["kidney glomerulus"])).vectors[0]! }];
    const r = await smartRank({
      question: "who won the cricket match", wordHits: [{ ref: "a", score: 2 }], vectors,
      textOf: () => "kidney glomerulus", tools: { embedder: new FakeEmbedder(), reranker: new FailingReranker() }, limit: 4,
    });
    expect(r.refs).toEqual(["a"]);
    expect(r.weak).toBe(true);
  });

  it("gives up on a question vector that takes too long", async () => {
    const slow = new Counting();
    slow.mode = "hang";
    await expect(smartRank({ question: "x", wordHits: [], vectors: [], textOf: () => "", tools: { embedder: slow, reranker: new FakeReranker() }, limit: 4, timeoutMs: 20 }))
      .rejects.toThrow();
  });

  it("uses Voyage only with a key, and the fakes only when asked", () => {
    expect(meaningToolsFrom({})).toBeNull();
    expect(meaningToolsFrom({ EMBEDDER: "fake" })?.embedder.model).toBe("fake");
    expect(meaningToolsFrom({ VOYAGE_API_KEY: "test" })?.embedder.model).toBe("voyage-4");
  });
});

describe("the setting and preparing books", () => {
  it("is off at first; the estimate is free; preparing sends each teaching page once", async () => {
    const { subjectId } = await subjectWithBook();
    expect(embedder.sent).toBe(0);
    const before = (await smart()).json();
    expect(before).toMatchObject({ available: true, on: false, model: "fake" });
    // 14 teaching pages; the review page is never sent.
    expect(before.subjects).toEqual([expect.objectContaining({ subjectId, pages: 14, embedded: 0, todo: 14 })]);
    expect(before.subjects[0].tokens).toBeGreaterThan(0);
    expect(embedder.sent).toBe(0);

    const done = await prepare(subjectId);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ embedded: 14, state: { pages: 14, embedded: 14, todo: 0, tokens: 0 } });
    expect(embedder.sent).toBe(14);
    expect((await prepare(subjectId)).json()).toMatchObject({ embedded: 0 });
    expect(embedder.sent).toBe(14);
  });

  it("can't be turned on without a Voyage key, and says so", async () => {
    library.useMeaning(null);
    expect((await smart()).json()).toEqual({ available: false, on: false, model: null, subjects: [] });
    const res = await turn(true);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain("VOYAGE_API_KEY");
  });

  it("a book added while it is on is prepared at once; a removed book's vectors go with it", async () => {
    const { subjectId } = await subjectWithBook();
    expect((await turn(true)).json().on).toBe(true);
    const second = await addBook(subjectId, [["The kidney filters blood in the glomerulus.", "Glomerular filtration rate is about 125 mL per minute."]], "Kidney");
    await library.prepared(subjectId);
    expect((await smart()).json().subjects[0]).toMatchObject({ pages: 15, embedded: 15, todo: 0 });
    await app.inject({ method: "DELETE", url: `/api/materials/${second}` });
    expect((await smart()).json().subjects[0]).toMatchObject({ pages: 14, embedded: 14 });
    const left = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM page_vectors WHERE material_id = $1", [second]);
    expect(left.rows[0]!.n).toBe(0);
  });
});

describe("answers with smarter search", () => {
  it("off: word search, as before", async () => {
    const { subjectId } = await subjectWithBook();
    await prepare(subjectId);
    const answer = await ask(await chatIn(subjectId), { content: "What is the dicrotic notch?" });
    expect(answer.contextInfo?.book).toMatchObject({ how: "search", search: "words" });
    expect(answer.contextInfo?.book?.fallback).toBeUndefined();
  });

  it("on and prepared: smarter search finds the pages; never a review page", async () => {
    const { subjectId } = await subjectWithBook();
    await prepare(subjectId);
    await turn(true);
    const answer = await ask(await chatIn(subjectId), { content: "What is the dicrotic notch?" });
    expect(answer.contextInfo?.book).toMatchObject({ how: "search", search: "smart" });
    expect(answer.contextInfo?.book?.pages[0]?.pdfPage).toBe(4);
    expect(answer.contextInfo!.book!.pages.length).toBeLessThanOrEqual(4);
    expect(answer.contextInfo!.book!.pages.map((p) => p.pdfPage)).not.toContain(15);
  });

  it("on: no Haiku terms call before the search; off: the terms are asked for, as before", async () => {
    const { subjectId } = await subjectWithBook();
    await prepare(subjectId);
    const thread = await chatIn(subjectId);
    await ask(thread, { content: "What is the dicrotic notch?" });
    expect(provider.termsAsked).toBe(1);
    await turn(true);
    const on = await ask(thread, { content: "What is the dicrotic notch?" });
    expect(provider.termsAsked).toBe(1);
    expect(on.contextInfo?.book).toMatchObject({ search: "smart" });
    expect(on.contextInfo?.book?.terms).toBeUndefined();
  });

  it("on but falling back to words: the terms are asked for then, so word search still gets them", async () => {
    const { subjectId } = await subjectWithBook();
    await turn(true);
    const answer = await ask(await chatIn(subjectId), { content: "What makes the heartbeat start on its own?" });
    expect(provider.termsAsked).toBe(1);
    expect(answer.contextInfo?.book).toMatchObject({ search: "words", fallback: "books not prepared", terms: ["sinoatrial node", "pacemaker cells", "autorhythmicity"] });
    expect(answer.contextInfo?.book?.pages[0]?.pdfPage).toBe(2);
  });

  it("on but not prepared, or Voyage failing: falls back to word search and says why", async () => {
    const { subjectId } = await subjectWithBook();
    await turn(true);
    const thread = await chatIn(subjectId);
    expect((await ask(thread, { content: "What is the dicrotic notch?" })).contextInfo?.book).toMatchObject({ search: "words", fallback: "books not prepared" });
    await prepare(subjectId);
    embedder.mode = "fail";
    const failed = await ask(thread, { content: "What is the dicrotic notch?" });
    expect(failed.contextInfo?.book).toMatchObject({ search: "words", fallback: "Voyage did not answer" });
    expect(failed.contextInfo?.book?.pages[0]?.pdfPage).toBe(4);
  });

  it("a weak match is told to Claude; strong matches are not", async () => {
    library.useMeaning({ embedder: new Steering(), reranker: new FakeReranker() });
    const { subjectId } = await subjectWithBook();
    await prepare(subjectId);
    await turn(true);
    const thread = await chatIn(subjectId);
    const offTopic = await ask(thread, { content: "Who won the cricket world cup in 1983?" });
    expect(offTopic.contextInfo?.book).toMatchObject({ search: "smart", weak: true });
    expect(provider.sent.at(-1)!.system).toContain(WEAK_MATCH_NOTE);
    const onTopic = await ask(thread, { content: "What is the dicrotic notch?" });
    expect(onTopic.contextInfo?.book?.weak).toBeUndefined();
    expect(provider.sent.at(-1)!.system).not.toContain(WEAK_MATCH_NOTE);
  });

  it("the weak-match line is added only when there are pages", () => {
    const page = { label: "Heart p. 1", materialId: "m", pdfPage: 1, printedPage: 1, bookName: "Heart", text: "x" };
    expect(withBook("S", { subject: "P", pages: [page], weak: true })).toContain(WEAK_MATCH_NOTE);
    expect(withBook("S", { subject: "P", pages: [], weak: true })).not.toContain(WEAK_MATCH_NOTE);
    expect(withBook("S", { subject: "P", pages: [page] })).not.toContain(WEAK_MATCH_NOTE);
  });
});
