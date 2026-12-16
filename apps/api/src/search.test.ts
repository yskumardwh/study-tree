import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom } from "./library.ts";
import { FakeProvider } from "./provider.ts";
import { EXTRA_WEIGHT, PageIndex, snippet, stem, words } from "./search.ts";
import { FIXTURE_PAGES, FIXTURE_QUESTIONS, FIXTURE_REVIEW } from "./searchFixture.ts";
import { Store } from "./store.ts";
import { makePdf } from "./testPdf.ts";

/**
 * Phase 1a slice 3 (16 Dec): search. The answer-key test runs free every time, so search can't quietly get worse.
 * The fake provider's textbook terms stand in for Haiku's.
 */

const fixtureIndex = () => new PageIndex(FIXTURE_PAGES.map((lines, i) => ({ materialId: "book", pdfPage: i + 1, text: lines.join("\n") })));
const fake = new FakeProvider();
const rankOf = (index: PageIndex, q: string, extra: string, right: number[]) =>
  index.search(q, extra, 5).findIndex((h) => right.includes(h.page.pdfPage)) + 1;

describe("words and ranking", () => {
  it("drops small and question words, keeps two-letter terms, and stems simply", () => {
    expect(words("What is the Rh factor? Explain the pH of blood.")).toEqual(["rh", "factor", "ph", "blood"]);
    expect(["contracts", "contracted", "contracting"].map(stem)).toEqual(["contract", "contract", "contract"]);
    expect(words("Café, naïve")).toEqual(["cafe", "naive"]);
  });

  it("answer key, textbook words: the right page comes first", async () => {
    const index = fixtureIndex();
    const misses = FIXTURE_QUESTIONS.filter((q) => q.kind === "textbook words")
      .map((q) => ({ q: q.q, at: rankOf(index, q.q, "", q.right) }))
      .filter((r) => r.at !== 1);
    expect(misses).toEqual([]);
  });

  it("answer key, everyday words: with textbook terms the right page is in the top 3", async () => {
    const index = fixtureIndex();
    const results = await Promise.all(
      FIXTURE_QUESTIONS.filter((q) => q.kind === "everyday words").map(async (q) => {
        const { terms } = await fake.searchTerms({ subject: "Physiology", question: q.q });
        return { q: q.q, plain: rankOf(index, q.q, "", q.right), helped: rankOf(index, q.q, terms.join(", "), q.right) };
      }),
    );
    expect(results.filter((r) => r.helped === 0 || r.helped > 3)).toEqual([]);
    // The terms help: at least one question is missed or ranked lower without them.
    expect(results.some((r) => r.plain === 0 || r.plain > r.helped)).toBe(true);
  });

  it("the student's own words count more than added terms", () => {
    const index = fixtureIndex();
    const blood = "blood groups, ABO system, antigens, antibodies, agglutination, transfusion";
    // Many related terms can outrank the one page about the asked word, but it stays in the top 3.
    expect(index.search("What is the Rh factor?", blood).slice(0, 3).map((h) => h.page.pdfPage)).toContain(10);
    // The same word scores less as an added term than as the student's own.
    const own = index.search("transfusion")[0]!;
    const added = index.search("", "transfusion")[0]!;
    expect(added.page.pdfPage).toBe(own.page.pdfPage);
    expect(added.score).toBeCloseTo(own.score * EXTRA_WEIGHT);
  });

  it("finds nothing for words no page has", () => {
    expect(fixtureIndex().search("quantum chromodynamics")).toEqual([]);
  });

  it("a snippet shows the matching words, cut at word boundaries", () => {
    const text = FIXTURE_PAGES[9]!.join("\n");
    const parts = snippet(text, "anti-Rh antibodies mother");
    expect(parts.filter((p) => p.hit).map((p) => p.text.toLowerCase())).toEqual(expect.arrayContaining(["rh", "mother", "antibodies"]));
    expect(parts.map((p) => p.text).join("").length).toBeLessThanOrEqual(250);
    const long = Array.from({ length: 80 }, (_, i) => `filler${i}`).join(" ") + " the dicrotic notch appears here " + "tail ".repeat(60);
    const cut = snippet(long, "dicrotic notch");
    expect(cut[0]!.text).toBe("…");
    expect(cut.at(-1)!.text).toBe("…");
    expect(cut.some((p) => p.hit && p.text === "dicrotic")).toBe(true);
  });
});

describe("search in a subject's books", () => {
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

  async function subjectWithBook(name = "Physiology", pages = [...FIXTURE_PAGES, ...FIXTURE_REVIEW]) {
    const s = (await app.inject({ method: "POST", url: "/api/subjects", payload: { name, examKind: "university" } })).json().subject;
    const res = await app.inject({
      method: "POST", url: `/api/subjects/${s.id}/materials?file=Heart.pdf&name=Heart and blood`,
      headers: { "content-type": "application/pdf" }, payload: makePdf(pages),
    });
    await library.settled(res.json().material.id);
    return { subjectId: s.id as string, materialId: res.json().material.id as string };
  }
  const search = (subjectId: string, payload: object) => app.inject({ method: "POST", url: `/api/subjects/${subjectId}/search`, payload });

  it("returns the best pages with the book's name, page and a snippet; no Claude call by default", async () => {
    const { subjectId, materialId } = await subjectWithBook();
    const res = await search(subjectId, { query: "What is the dicrotic notch?" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ searched: 14, terms: null, termsError: null, usage: null });
    expect(body.hits[0]).toMatchObject({ materialId, bookName: "Heart and blood", pdfPage: 4, printedPage: null });
    expect(body.hits[0].snippet.filter((p: { hit: boolean }) => p.hit).map((p: { text: string }) => p.text)).toEqual(["dicrotic", "notch"]);
  });

  it("never returns review pages", async () => {
    const { subjectId } = await subjectWithBook();
    const hits = (await search(subjectId, { query: "Review questions: describe the heart sounds" })).json().hits;
    expect(hits.map((h: { pdfPage: number }) => h.pdfPage)).not.toContain(15);
  });

  it("with terms, adds the textbook terms and their cost, and finds pages the plain words miss", async () => {
    const { subjectId } = await subjectWithBook();
    const body = (await search(subjectId, { query: "What makes the heartbeat start on its own?", terms: true })).json();
    expect(body.terms).toEqual(["sinoatrial node", "pacemaker cells", "autorhythmicity"]);
    expect(body.usage).toMatchObject({ model: null, inputTokens: 0, outputTokens: 0 });
    expect(body.hits[0].pdfPage).toBe(2);
  });

  it("when the terms call fails, still searches the student's words and says so", async () => {
    const { subjectId } = await subjectWithBook();
    const body = (await search(subjectId, { query: "dicrotic notch [terms-fails]", terms: true })).json();
    expect(body.termsError).toMatch(/Searched your words only/);
    expect(body.hits[0].pdfPage).toBe(4);
  });

  it("searches only this subject's books, and sees a new book and a removed one", async () => {
    const { subjectId, materialId } = await subjectWithBook();
    const other = await subjectWithBook("Commerce", [["Partnership", "A partnership deed sets out the share of profit."], ["Sole trader", "One owner."]]);
    expect((await search(subjectId, { query: "partnership deed" })).json().hits).toEqual([]);
    expect((await search(other.subjectId, { query: "partnership deed" })).json().hits[0].pdfPage).toBe(1);
    await app.inject({ method: "DELETE", url: `/api/materials/${materialId}` });
    expect((await search(subjectId, { query: "dicrotic notch" })).json()).toMatchObject({ hits: [], searched: 0 });
  });

  it("uses the book's page numbers once they are set", async () => {
    const { subjectId, materialId } = await subjectWithBook();
    await app.inject({ method: "PUT", url: `/api/materials/${materialId}/page-numbers`, payload: { pdfPage: 1, printedPage: 801 } });
    expect((await search(subjectId, { query: "dicrotic notch" })).json().hits[0]).toMatchObject({ pdfPage: 4, printedPage: 804 });
  });

  it("refuses empty words and a subject that is not there", async () => {
    const { subjectId } = await subjectWithBook();
    expect((await search(subjectId, { query: "  " })).statusCode).toBe(400);
    expect((await search("missing", { query: "heart" })).statusCode).toBe(404);
  });
});
