import { rmSync } from "node:fs";
import { TopicMapResponse } from "@study-tree/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider } from "./provider.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "./searchFixture.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * R5 Connect the ideas (20 Dec): the switch, the topic map and the student's links, with the fake models. The fake
 * map takes four ideas from the first page's long words and one book link (the page's first sentence); the fake
 * check makes "decreases" contradict and "contrasts with" not in the book, anything else supported.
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

/** A topic with pages on the fixture heart book. */
async function topic(): Promise<string> {
  const subject = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Physiology", examKind: "university" } })).json().subject;
  const added = await app.inject({
    method: "POST", url: `/api/subjects/${subject.id}/materials?file=Heart.pdf&name=Heart`,
    headers: { "content-type": "application/pdf" }, payload: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]),
  });
  await library.settled(added.json().material.id);
  await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/syllabus`, payload: { text: "Unit 1 The heart\nThe conduction system" } });
  const linked = (await app.inject({ method: "POST", url: `/api/subjects/${subject.id}/link` })).json().subject;
  return linked.topics[0].id as string;
}

const mapOf = (res: { json(): unknown }) => TopicMapResponse.parse(res.json()).map!;

describe("R5 Connect the ideas", () => {
  it("is off until switched on; a topic has no map until one is made", async () => {
    const id = await topic();
    expect((await app.inject({ method: "GET", url: "/api/subject-map" })).json()).toEqual({ on: false });
    const off = await app.inject({ method: "POST", url: `/api/topics/${id}/map` });
    expect(off.statusCode).toBe(409);
    expect(off.json().error).toContain("Turn it on in My books");
    expect((await app.inject({ method: "PUT", url: "/api/subject-map", payload: { on: true } })).json()).toEqual({ on: true });
    expect((await app.inject({ method: "GET", url: `/api/topics/${id}/map` })).json()).toEqual({ map: null });
  });

  it("makes the map: ideas with their pages, the book's links hidden until asked for", async () => {
    const id = await topic();
    await app.inject({ method: "PUT", url: "/api/subject-map", payload: { on: true } });
    const map = mapOf(await app.inject({ method: "POST", url: `/api/topics/${id}/map` }));
    expect(map.ideas).toHaveLength(4);
    expect(map.ideas[0]!.page?.label).toMatch(/Heart/);
    expect(map.links).toEqual([]);
    expect(map.hidden).toBe(1);
    // Saved: reading it again costs nothing.
    expect(mapOf(await app.inject({ method: "GET", url: `/api/topics/${id}/map` })).ideas.map((i) => i.id)).toEqual(map.ideas.map((i) => i.id));
    // A missed link, shown on request; then none are left.
    const shown = mapOf(await app.inject({ method: "POST", url: `/api/topics/${id}/map/reveal` }));
    expect(shown.links).toHaveLength(1);
    expect(shown.links[0]).toMatchObject({ by: "book", type: "is part of", verdict: "supported", fromId: map.ideas[0]!.id, toId: map.ideas[1]!.id });
    expect(shown.links[0]!.card?.question).toMatch(/^What is .+ a part of\?$/);
    expect(shown.hidden).toBe(0);
    expect((await app.inject({ method: "POST", url: `/api/topics/${id}/map/reveal` })).statusCode).toBe(400);
  });

  it("checks the student's links: green makes a card, red and grey don't; links can be removed", async () => {
    const id = await topic();
    await app.inject({ method: "PUT", url: "/api/subject-map", payload: { on: true } });
    const [a, b, c] = mapOf(await app.inject({ method: "POST", url: `/api/topics/${id}/map` })).ideas;
    const add = (fromId: string, type: string, toId: string) => app.inject({ method: "POST", url: `/api/topics/${id}/map/links`, payload: { fromId, type, toId } });

    const green = mapOf(await add(a!.id, "causes", b!.id)).links.at(-1)!;
    expect(green).toMatchObject({ by: "you", verdict: "supported" });
    expect(green.card?.question).toMatch(/^How does .+ affect .+\?$/);
    expect(green.page?.label).toMatch(/Heart/);
    const red = mapOf(await add(b!.id, "decreases", c!.id)).links.at(-1)!;
    expect(red).toMatchObject({ verdict: "contradicts", card: null });
    const grey = mapOf(await add(a!.id, "contrasts with", c!.id)).links.at(-1)!;
    expect(grey).toMatchObject({ verdict: "not in book", card: null });

    expect((await add(a!.id, "causes", b!.id)).json().error).toContain("already");
    expect((await add(a!.id, "causes", a!.id)).statusCode).toBe(400);
    expect((await add(a!.id, "not a type", b!.id)).statusCode).toBe(400);

    const after = mapOf(await app.inject({ method: "DELETE", url: `/api/map-links/${red.id}` }));
    expect(after.links.map((l) => l.id)).toEqual([green.id, grey.id]);
    expect((await app.inject({ method: "DELETE", url: `/api/map-links/${red.id}` })).statusCode).toBe(404);
  });

  it("a book link the student made already is not offered as missed", async () => {
    const id = await topic();
    await app.inject({ method: "PUT", url: "/api/subject-map", payload: { on: true } });
    const [a, b] = mapOf(await app.inject({ method: "POST", url: `/api/topics/${id}/map` })).ideas;
    const map = mapOf(await app.inject({ method: "POST", url: `/api/topics/${id}/map/links`, payload: { fromId: a!.id, type: "is part of", toId: b!.id } }));
    expect(map.hidden).toBe(0);
    expect((await app.inject({ method: "POST", url: `/api/topics/${id}/map/reveal` })).statusCode).toBe(400);
  });
});
