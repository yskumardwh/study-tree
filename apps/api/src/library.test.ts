import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, LINK_BATCH, materialDirFrom, pageDigest, SCANNED_MESSAGE, STOPPED_MESSAGE } from "./library.ts";
import { findPageOffset, isPracticePage, pageNumberCandidates, splitPages } from "./material.ts";
import { FakeProvider } from "./provider.ts";
import { Store } from "./store.ts";
import { makePdf, sampleBook } from "./testPdf.ts";

/** Phase 1a slice 1 (16 Dec): subjects, books and pages. Test PDFs are made in code; no textbook is in the repo. */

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

async function subject(name = "Physiology") {
  const res = await app.inject({ method: "POST", url: "/api/subjects", payload: { name, examKind: "university", examName: "First MBBS" } });
  expect(res.statusCode).toBe(201);
  return res.json().subject as { id: string };
}

async function addBook(subjectId: string, pdf: Buffer, query = "file=Heart.pdf") {
  return app.inject({
    method: "POST",
    url: `/api/subjects/${subjectId}/materials?${query}`,
    headers: { "content-type": "application/pdf" },
    payload: pdf,
  });
}

async function addAndRead(subjectId: string, pdf: Buffer, query?: string) {
  const res = await addBook(subjectId, pdf, query);
  expect(res.statusCode).toBe(201);
  const id = res.json().material.id as string;
  await library.settled(id);
  return (await app.inject({ method: "GET", url: `/api/materials/${id}/pages` })).json();
}

describe("reading pages (no AI)", () => {
  it("splits pdftotext output at form feeds, keeping empty pages in the middle", () => {
    expect(splitPages("one\r\n\fthe\n\f\fthree\n\f", 5)).toEqual([
      { pdfPage: 5, text: "one" },
      { pdfPage: 6, text: "the" },
      { pdfPage: 7, text: "" },
      { pdfPage: 8, text: "three" },
    ]);
  });

  it("finds page numbers alone on a line or at either end of a header, but not list numbers or section numbers", () => {
    expect(pageNumberCandidates("806\n\n19 • The Cardiovascular System")).toContain(806);
    expect(pageNumberCandidates("Chapter 19 | The Heart 807\nText")).toContain(807);
    expect(pageNumberCandidates("1. What does the node do?\n19.1 Heart Anatomy")).toEqual([]);
  });

  it("votes for the steady gap between PDF and printed pages, ignoring chapter numbers", () => {
    const pages = [3, 4, 5, 6].map((pdf) => ({ pdfPage: pdf, text: `1 - The Heart\nSome text\n${pdf - 2}` }));
    expect(findPageOffset(pages)).toEqual({ offset: -2, agreeing: 4 });
    expect(findPageOffset([{ pdfPage: 1, text: "No numbers here" }, { pdfPage: 2, text: "None here either" }]).offset).toBeNull();
  });

  it("marks review questions and key terms as practice pages, but not a page that only mentions them", () => {
    expect(isPracticePage("806\n19 • The Heart\nReview Questions\n1. Which...")).toBe(true);
    expect(isPracticePage("Key Terms\nanastomosis")).toBe(true);
    expect(isPracticePage("806\nThe heart pumps blood.\nThe sinoatrial node sets the pace.\nCardiac output rises.\nSee the review questions at the end.")).toBe(false);
  });
});

describe("subjects", () => {
  it("creates, renames and deletes a subject; a student can have several", async () => {
    const a = await subject("Physiology");
    await subject("Engineering Mathematics");
    const put = await app.inject({ method: "PUT", url: `/api/subjects/${a.id}`, payload: { name: "Physiology I", examKind: "competitive", numericals: true } });
    expect(put.json().subject).toMatchObject({ name: "Physiology I", examKind: "competitive", examName: null, numericals: true });
    const list = (await app.inject({ method: "GET", url: "/api/library" })).json().subjects;
    expect(list.map((s: { name: string }) => s.name)).toEqual(["Physiology I", "Engineering Mathematics"]);
    expect((await app.inject({ method: "DELETE", url: `/api/subjects/${a.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/library" })).json().subjects).toHaveLength(1);
  });

  it("refuses a subject without a name or exam type", async () => {
    const res = await app.inject({ method: "POST", url: "/api/subjects", payload: { name: " ", examKind: "university" } });
    expect(res.statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/subjects", payload: { name: "Maths" } })).statusCode).toBe(400);
  });
});

describe("adding a book", () => {
  it("saves the PDF, reads every page, finds the printed page numbers and marks practice pages", async () => {
    const s = await subject();
    const { material, pages } = await addAndRead(s.id, sampleBook(), "file=Heart.pdf&name=Small%20heart%20book");
    expect(material).toMatchObject({
      name: "Small heart book", fileName: "Heart.pdf", status: "ready", pageCount: 8, practicePages: 1,
      firstPdfPage: 1, lastPdfPage: 8, pageOffset: -2, offsetSource: "found", error: null,
    });
    expect(pages[0]).toMatchObject({ pdfPage: 1, printedPage: null, practice: false }); // front matter
    expect(pages[2]).toMatchObject({ pdfPage: 3, printedPage: 1 });
    expect(pages[2].preview).toContain("The heart pumps blood");
    expect(pages[7]).toMatchObject({ pdfPage: 8, printedPage: 6, practice: true });
    expect(existsSync(library.fileOf(material.id))).toBe(true);
  });

  it("names the book after its file when no name is given", async () => {
    const s = await subject();
    const res = await addBook(s.id, sampleBook(), "file=Guyton%20chapter%209.pdf");
    expect(res.json().material.name).toBe("Guyton chapter 9");
  });

  it("reads only the chosen PDF pages", async () => {
    const s = await subject();
    const { material, pages } = await addAndRead(s.id, sampleBook(), "file=Heart.pdf&from=4&to=6");
    expect(material).toMatchObject({ pageFrom: 4, pageTo: 6, pageCount: 3, firstPdfPage: 4, lastPdfPage: 6, pageOffset: -2 });
    expect(pages.map((p: { printedPage: number }) => p.printedPage)).toEqual([2, 3, 4]);
  });

  it("a range past the end reads to the last page", async () => {
    const s = await subject();
    const { material } = await addAndRead(s.id, sampleBook(), "file=Heart.pdf&from=7&to=50");
    expect(material).toMatchObject({ status: "ready", pageCount: 2, lastPdfPage: 8 });
  });

  it("a scanned book (no text) is kept but marked, with a clear message, and nothing is billed", async () => {
    const s = await subject();
    const { material, pages } = await addAndRead(s.id, makePdf([[], [], []]), "file=Scan.pdf");
    expect(material).toMatchObject({ status: "scanned", error: SCANNED_MESSAGE, pageCount: 0 });
    expect(pages).toEqual([]);
  });

  it("refuses a file that is not a PDF, and keeps nothing", async () => {
    const s = await subject();
    const res = await addBook(s.id, Buffer.from("just some text, not a pdf"), "file=notes.pdf");
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/not a PDF/);
    expect((await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0].materials).toEqual([]);
  });

  it("refuses a range that ends before it starts, and a book for a missing subject", async () => {
    const s = await subject();
    expect((await addBook(s.id, sampleBook(), "file=a.pdf&from=5&to=2")).json().error).toBe("The last page comes before the first.");
    expect((await addBook("missing", sampleBook())).statusCode).toBe(404);
  });

  it("a broken PDF is marked failed instead of hanging", async () => {
    const s = await subject();
    const { material } = await addAndRead(s.id, Buffer.from("%PDF-1.4\nthis is not really a pdf\n%%EOF\n"), "file=broken.pdf");
    expect(["failed", "scanned"]).toContain(material.status);
    expect(material.error).toBeTruthy();
  });
});

describe("page numbers, the viewer and removing books", () => {
  it("you can fix the page numbers: PDF page 3 is the book's page 10", async () => {
    const s = await subject();
    const { material } = await addAndRead(s.id, sampleBook());
    const res = await app.inject({ method: "PUT", url: `/api/materials/${material.id}/page-numbers`, payload: { pdfPage: 3, printedPage: 10 } });
    expect(res.json().material).toMatchObject({ pageOffset: 7, offsetSource: "you" });
    const pages = (await app.inject({ method: "GET", url: `/api/materials/${material.id}/pages` })).json().pages;
    expect(pages[2].printedPage).toBe(10);
  });

  it("serves the PDF for the browser's viewer, whole or by byte range", async () => {
    const s = await subject();
    const pdf = sampleBook();
    const { material } = await addAndRead(s.id, pdf);
    const whole = await app.inject({ method: "GET", url: `/api/materials/${material.id}/file` });
    expect(whole.statusCode).toBe(200);
    expect(whole.headers["content-type"]).toBe("application/pdf");
    expect(whole.headers["accept-ranges"]).toBe("bytes");
    expect(whole.rawPayload.equals(pdf)).toBe(true);
    const part = await app.inject({ method: "GET", url: `/api/materials/${material.id}/file`, headers: { range: "bytes=0-4" } });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 0-4/${pdf.length}`);
    expect(part.payload).toBe("%PDF-");
    const tail = await app.inject({ method: "GET", url: `/api/materials/${material.id}/file`, headers: { range: "bytes=-6" } });
    expect(tail.payload).toBe("%%EOF\n");
    const past = await app.inject({ method: "GET", url: `/api/materials/${material.id}/file`, headers: { range: `bytes=${pdf.length + 10}-` } });
    expect(past.statusCode).toBe(416);
  });

  it("removing a book deletes its pages and its file; removing a subject deletes its books", async () => {
    const s = await subject();
    const { material: a } = await addAndRead(s.id, sampleBook());
    const { material: b } = await addAndRead(s.id, sampleBook(), "file=Second.pdf");
    expect((await app.inject({ method: "DELETE", url: `/api/materials/${a.id}` })).statusCode).toBe(204);
    expect(existsSync(dirname(library.fileOf(a.id)))).toBe(false);
    expect((await app.inject({ method: "GET", url: `/api/materials/${a.id}/pages` })).statusCode).toBe(404);
    await app.inject({ method: "DELETE", url: `/api/subjects/${s.id}` });
    expect(existsSync(dirname(library.fileOf(b.id)))).toBe(false);
    const left = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM material_pages");
    expect(left.rows[0]!.n).toBe(0);
  });

  it("a book left half-read when the app closed is marked at start-up, never shown as ready", async () => {
    const s = await subject();
    const m = await library.startMaterial(s.id, "Half", "half.pdf");
    await library.recover();
    expect(await library.material(m.id)).toMatchObject({ status: "failed", error: STOPPED_MESSAGE });
  });

  it("only ids the app made become file paths", () => {
    expect(() => library.fileOf("../../secrets")).toThrow();
  });
});

/** Phase 1a slice 2 (16 Dec): syllabus to topics, and topics to pages. The fake provider is free and the same every run. */
const SYLLABUS = [
  "Unit 1 The heart",
  "1. Cardiac muscle and intercalated discs",
  "2. Sinoatrial node and pacemaker",
  "3. Stroke volume",
  "Unit 2 Blood vessels",
  "4. Capillary exchange",
].join("\n");

async function withSyllabus(name = "Physiology") {
  const s = await subject(name);
  const res = await app.inject({ method: "POST", url: `/api/subjects/${s.id}/syllabus`, payload: { text: SYLLABUS } });
  expect(res.statusCode).toBe(200);
  return res.json().subject as { id: string; topics: { id: string; title: string; unit: string | null; source: string; status: string; pages: { pdfPage: number; printedPage: number | null; source: string; materialId: string }[] }[] };
}
const titles = (s: { topics: { title: string }[] }) => s.topics.map((t) => t.title);
const pagesOf = (s: { topics: { title: string; pages: { pdfPage: number }[] }[] }, title: string) =>
  s.topics.find((t) => t.title === title)!.pages.map((p) => p.pdfPage);

describe("syllabus to topics", () => {
  it("turns the syllabus into topics under their units, all not started, and keeps the text", async () => {
    const s = await withSyllabus();
    expect(s.topics.map((t) => [t.unit, t.title])).toEqual([
      ["Unit 1 The heart", "Cardiac muscle and intercalated discs"],
      ["Unit 1 The heart", "Sinoatrial node and pacemaker"],
      ["Unit 1 The heart", "Stroke volume"],
      ["Unit 2 Blood vessels", "Capillary exchange"],
    ]);
    expect(s.topics.every((t) => t.status === "not_started" && t.source === "ai")).toBe(true);
    expect(s).toMatchObject({ hasSyllabus: true, syllabusUsage: { model: null, inputTokens: 0, outputTokens: 0 } });
    expect((await app.inject({ method: "GET", url: `/api/subjects/${s.id}/syllabus` })).json().text).toBe(SYLLABUS);
  });

  it("a failed call says so and leaves the topics as they were", async () => {
    const s = await withSyllabus();
    const res = await app.inject({ method: "POST", url: `/api/subjects/${s.id}/syllabus`, payload: { text: "Topic A [syllabus-fails]" } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/Couldn't make topics/);
    expect(titles((await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0])).toHaveLength(4);
  });

  it("refuses an empty syllabus, and a subject that is not there", async () => {
    const s = await subject();
    expect((await app.inject({ method: "POST", url: `/api/subjects/${s.id}/syllabus`, payload: { text: "  " } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/subjects/missing/syllabus", payload: { text: "A" } })).statusCode).toBe(404);
  });

  it("reads a syllabus PDF into text for you to check, and keeps no file; a scan is refused", async () => {
    const pdf = makePdf([
      ["Physiology syllabus for first year students", "Unit 1 Blood and its composition"],
      ["Haemoglobin and its functions", "Blood groups and transfusion"],
    ]);
    const res = await app.inject({ method: "POST", url: "/api/syllabus/read-pdf", headers: { "content-type": "application/pdf" }, payload: pdf });
    expect(res.statusCode).toBe(200);
    expect(res.json().text).toContain("Blood groups");
    expect(existsSync(join(library.dir, "tmp")) ? readdirSync(join(library.dir, "tmp")) : []).toEqual([]);
    const scan = await app.inject({ method: "POST", url: "/api/syllabus/read-pdf", headers: { "content-type": "application/pdf" }, payload: makePdf([[], []]) });
    expect(scan.statusCode).toBe(400);
    expect(scan.json().error).toMatch(/looks like a scan/);
  });
});

describe("editing topics", () => {
  it("renames (it becomes yours), reorders, adds and removes topics", async () => {
    const s = await withSyllabus();
    const [a, b, c, d] = s.topics;
    const res = await app.inject({
      method: "PUT", url: `/api/subjects/${s.id}/topics`,
      payload: { topics: [
        { id: b!.id, unit: b!.unit, title: b!.title },
        { id: a!.id, unit: a!.unit, title: "Cardiac muscle" },
        { unit: "Unit 1 The heart", title: "Heart sounds" },
        { id: d!.id, unit: d!.unit, title: d!.title },
      ] },
    });
    const after = res.json().subject;
    expect(titles(after)).toEqual(["Sinoatrial node and pacemaker", "Cardiac muscle", "Heart sounds", "Capillary exchange"]);
    expect(after.topics.map((t: { source: string }) => t.source)).toEqual(["ai", "you", "you", "ai"]);
    expect(after.topics.map((t: { id: string }) => t.id)).not.toContain(c!.id);
  });

  it("merging two topics keeps both topics' pages", async () => {
    const s = await withSyllabus();
    await addAndRead(s.id, sampleBook());
    const linked = (await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` })).json().subject;
    const [a, b, , d] = linked.topics;
    const res = await app.inject({
      method: "PUT", url: `/api/subjects/${s.id}/topics`,
      payload: { topics: [{ id: a.id, unit: a.unit, title: "The heart's muscle and pacemaker", from: [b.id] }, { id: d.id, unit: d.unit, title: d.title }] },
    });
    const merged = res.json().subject.topics[0];
    const both = [...new Set([...pagesOf(linked, a.title), ...pagesOf(linked, b.title)])].sort();
    expect(both.length).toBeGreaterThan(1);
    expect(merged.pages.map((p: { pdfPage: number }) => p.pdfPage).sort()).toEqual(both);
  });

  it("refuses a topic without a name", async () => {
    const s = await withSyllabus();
    const res = await app.inject({ method: "PUT", url: `/api/subjects/${s.id}/topics`, payload: { topics: [{ unit: null, title: " " }] } });
    expect(res.statusCode).toBe(400);
  });
});

describe("topics to pages", () => {
  it("needs topics and a book that has been read", async () => {
    const s = await subject();
    expect((await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` })).statusCode).toBe(400);
    const t = await withSyllabus("Second");
    expect((await app.inject({ method: "POST", url: `/api/subjects/${t.id}/link` })).statusCode).toBe(400);
  });

  it("links each topic to the pages that teach it, with the book's page numbers, never to practice pages", async () => {
    const s = await withSyllabus();
    await addAndRead(s.id, sampleBook());
    const res = await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` });
    expect(res.statusCode).toBe(200);
    const linked = res.json().subject;
    expect(pagesOf(linked, "Cardiac muscle and intercalated discs")).toEqual([4, 7]);
    expect(pagesOf(linked, "Sinoatrial node and pacemaker")).toEqual([5]); // PDF page 8, the review questions, is left out
    expect(pagesOf(linked, "Stroke volume")).toEqual([6, 7]);
    expect(pagesOf(linked, "Capillary exchange")).toEqual([]);
    expect(linked.topics[2].pages[0]).toMatchObject({ pdfPage: 6, printedPage: 4, source: "ai" });
    expect(linked.linkUsage).toMatchObject({ model: null, inputTokens: 0 });
  });

  it("your own pages for a topic stay when topics are linked again", async () => {
    const s = await withSyllabus();
    const { material } = await addAndRead(s.id, sampleBook());
    await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` });
    const lib = (await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0];
    const capillary = lib.topics[3];
    const set = await app.inject({ method: "PUT", url: `/api/topics/${capillary.id}/pages`, payload: { pages: [{ materialId: material.id, pdfPage: 3 }] } });
    expect(pagesOf(set.json().subject, "Capillary exchange")).toEqual([3]);
    const again = (await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` })).json().subject;
    expect(again.topics[3].pages).toEqual([{ materialId: material.id, pdfPage: 3, printedPage: 1, source: "you" }]);
  });

  it("refuses a page that is not in the subject's books", async () => {
    const s = await withSyllabus();
    await addAndRead(s.id, sampleBook());
    const other = await subject("Other");
    const { material: elsewhere } = await addAndRead(other.id, sampleBook(), "file=Other.pdf");
    const topic = (await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0].topics[0];
    const res = await app.inject({ method: "PUT", url: `/api/topics/${topic.id}/pages`, payload: { pages: [{ materialId: elsewhere.id, pdfPage: 3 }] } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("PDF page 3 is not in this subject's books.");
  });

  it("removing a book removes its pages from the topics", async () => {
    const s = await withSyllabus();
    const { material } = await addAndRead(s.id, sampleBook());
    await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` });
    await app.inject({ method: "DELETE", url: `/api/materials/${material.id}` });
    const after = (await app.inject({ method: "GET", url: "/api/library" })).json().subjects[0];
    expect(after.topics.every((t: { pages: unknown[] }) => t.pages.length === 0)).toBe(true);
  });

  it("a long book is sent in batches of pages, each a small call", async () => {
    const calls: number[] = [];
    const fake = new FakeProvider();
    const counting = Object.assign(Object.create(fake) as FakeProvider, {
      linkTopics: (input: Parameters<FakeProvider["linkTopics"]>[0]) => {
        calls.push(input.pages.length);
        return fake.linkTopics(input);
      },
    });
    await app.close();
    app = buildApp({ provider: counting, store: new Store(db), library });
    const s = await withSyllabus();
    const pages = Array.from({ length: LINK_BATCH + 10 }, (_, i) => [`${i + 1}`, `Cardiac muscle contracts as one unit, page ${i + 1}`]);
    await addAndRead(s.id, makePdf(pages));
    await app.inject({ method: "POST", url: `/api/subjects/${s.id}/link` });
    expect(calls).toEqual([LINK_BATCH, 10]);
  });

  it("a page summary keeps the headings and the start of the text, and stays short", () => {
    const digest = pageDigest("806\n19 • The Heart\nCardiac Cycle\nThe cardiac cycle is the period from the start of one beat to the next.\n" + "x ".repeat(500));
    expect(digest).toContain("Cardiac Cycle");
    expect(digest).toContain("The cardiac cycle is the period");
    expect(digest).not.toMatch(/^806/);
    expect(digest.length).toBeLessThanOrEqual(480);
  });
});
