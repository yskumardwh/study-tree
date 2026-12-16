import { existsSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb, type Db } from "./db.ts";
import { Library, materialDirFrom, SCANNED_MESSAGE, STOPPED_MESSAGE } from "./library.ts";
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
