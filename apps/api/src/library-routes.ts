import { createReadStream, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import {
  AddMaterialQuery,
  LibraryResponse,
  MaterialPagesResponse,
  MaterialResponse,
  PageNumbersBody,
  SubjectBody,
  SubjectResponse,
  BookSearchBody,
  BookSearchResponse,
  PrepareResponse,
  SmartSearchBody,
  SmartSearchResponse,
  SyllabusBody,
  SyllabusTextResponse,
  TopicPagesBody,
  TopicsBody,
} from "@study-tree/contracts";
import { PageNotFoundError, type Library } from "./library.ts";
import { printedPage } from "./material.ts";
import { snippet } from "./search.ts";
import { ShownError, type ChatProvider, type LinkResult } from "./provider.ts";

/** The biggest PDF accepted. The OpenStax Anatomy and Physiology book is about 476 MB. */
export const MAX_BOOK_BYTES = 1024 * 1024 * 1024;

const TOO_BIG = "This file is over 1 GB. Choose a smaller PDF, or split the book into parts.";
const NOT_PDF = "This file is not a PDF. Choose a PDF of the book.";

class UploadError extends Error {}

/** A syllabus PDF is small; 20 MB is plenty. */
const MAX_SYLLABUS_BYTES = 20 * 1024 * 1024;
const SYLLABUS_TOO_BIG = "This syllabus PDF is over 20 MB. Paste its text instead.";

/**
 * Saves an uploaded PDF chunk by chunk, so a wrong file is stopped at its first bytes. Leaving the loop early (throw)
 * ends the upload without waiting for the rest of it. Returns the size. Throws UploadError for a non-PDF or too big.
 */
async function receivePdf(body: AsyncIterable<Buffer>, path: string, limit: number, tooBig: string): Promise<number> {
  let bytes = 0;
  let head = Buffer.alloc(0);
  const out = await open(path, "w");
  try {
    for await (const chunk of body) {
      bytes += chunk.length;
      if (head.length < 5) head = Buffer.concat([head, chunk]).subarray(0, 5);
      if (head.length >= 5 && head.toString("latin1") !== "%PDF-") throw new UploadError(NOT_PDF);
      if (bytes > limit) throw new UploadError(tooBig);
      await out.write(chunk);
    }
  } finally {
    await out.close();
  }
  if (head.toString("latin1") !== "%PDF-") throw new UploadError(NOT_PDF);
  return bytes;
}

/**
 * Phase 1a slice 1 (16 Dec): subjects and books. Registered in their own scope, so the PDF upload's raw body
 * handling applies to these routes only.
 */
export async function libraryRoutes(app: FastifyInstance, opts: { library: Library; provider: ChatProvider }): Promise<void> {
  const { library, provider } = opts;
  const gone = { error: "This subject is not there any more." };
  /** Claude problems the student can act on come back as their message; anything else is a real error. */
  const shown = (reply: { code(n: number): { send(b: unknown): unknown } }, err: unknown) => {
    if (err instanceof ShownError) return reply.code(502).send({ error: err.message });
    throw err;
  };
  const subjectReply = async (id: string) => SubjectResponse.parse({ subject: await library.subject(id) });

  // A PDF arrives as the raw request body and is streamed straight to disk, never held in memory.
  app.addContentTypeParser("application/pdf", (_req, payload, done) => done(null, payload));

  app.get("/api/library", async () => LibraryResponse.parse({ subjects: await library.subjects() }));

  // ---------- Part B (19 Dec): smarter search ----------

  const smartReply = async () => {
    const s = await library.smartSearch();
    const subjects = [];
    if (s.available) {
      for (const subject of await library.subjects()) {
        const state = await library.prepareState(subject.id);
        if (state) subjects.push({ subjectId: subject.id, ...state });
      }
    }
    return SmartSearchResponse.parse({ ...s, subjects });
  };

  app.get("/api/smart-search", smartReply);

  app.put("/api/smart-search", async (req, reply) => {
    const parsed = SmartSearchBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Say whether smarter search is on." });
    if (parsed.data.on && !(await library.smartSearch()).available) {
      return reply.code(409).send({ error: "Smarter search needs a Voyage key (VOYAGE_API_KEY in the .env file)." });
    }
    await library.setSmartSearch(parsed.data.on);
    return smartReply();
  });

  /** Sends a subject's unprepared pages to Voyage once. The page shows the estimate first; this is the paid step. */
  app.post<{ Params: { id: string } }>("/api/subjects/:id/prepare-search", async (req, reply) => {
    if (!(await library.smartSearch()).available) return reply.code(409).send({ error: "Smarter search needs a Voyage key (VOYAGE_API_KEY in the .env file)." });
    let done;
    try {
      done = await library.prepare(req.params.id);
    } catch (err) {
      console.error("preparing for smarter search failed", err);
      return reply.code(502).send({ error: "Voyage did not answer. Pages prepared so far are kept; try again later." });
    }
    if (!done) return reply.code(404).send({ error: "This subject is not there any more." });
    return PrepareResponse.parse({ ...done, state: await library.prepareState(req.params.id) });
  });

  app.post("/api/subjects", async (req, reply) => {
    const parsed = SubjectBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A subject needs a name (up to 80 characters) and an exam type." });
    return reply.code(201).send(SubjectResponse.parse({ subject: await library.createSubject(parsed.data) }));
  });

  app.put<{ Params: { id: string } }>("/api/subjects/:id", async (req, reply) => {
    const parsed = SubjectBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A subject needs a name (up to 80 characters) and an exam type." });
    const subject = await library.updateSubject(req.params.id, parsed.data);
    if (!subject) return reply.code(404).send({ error: "This subject is not there any more." });
    return SubjectResponse.parse({ subject });
  });

  app.delete<{ Params: { id: string } }>("/api/subjects/:id", async (req, reply) => {
    if (!(await library.deleteSubject(req.params.id))) return reply.code(404).send({ error: "This subject is not there any more." });
    return reply.code(204).send();
  });

  /** Adding a book: the PDF is the body; name, file name and the page range come in the address. */
  app.post<{ Params: { id: string } }>(
    "/api/subjects/:id/materials",
    { bodyLimit: MAX_BOOK_BYTES },
    async (req, reply) => {
      if (!req.headers["content-type"]?.startsWith("application/pdf")) return reply.code(415).send({ error: NOT_PDF });
      const query = AddMaterialQuery.safeParse(req.query);
      if (!query.success) {
        return reply.code(400).send({ error: query.error.issues[0]?.message.startsWith("The last page") ? query.error.issues[0].message : "Check the book's name and page numbers." });
      }
      if (!(await library.subject(req.params.id))) return reply.code(404).send({ error: "This subject is not there any more." });
      const length = Number(req.headers["content-length"] ?? 0);
      if (length > MAX_BOOK_BYTES) return reply.code(413).send({ error: TOO_BIG });

      const { file, from, to } = query.data;
      const name = query.data.name ?? file.replace(/\.pdf$/i, "");
      const material = await library.startMaterial(req.params.id, name, file, from, to);
      let bytes: number;
      try {
        bytes = await receivePdf(req.body as AsyncIterable<Buffer>, library.fileOf(material.id), MAX_BOOK_BYTES, TOO_BIG);
      } catch (err) {
        await library.discard(material.id);
        if (err instanceof UploadError) return reply.code(err.message === TOO_BIG ? 413 : 400).send({ error: err.message });
        throw err;
      }
      return reply.code(201).send(MaterialResponse.parse({ material: await library.saved(material.id, bytes) }));
    },
  );

  app.get<{ Params: { id: string } }>("/api/materials/:id/pages", async (req, reply) => {
    const found = await library.pages(req.params.id);
    if (!found) return reply.code(404).send({ error: "This book is not there any more." });
    return MaterialPagesResponse.parse(found);
  });

  app.put<{ Params: { id: string } }>("/api/materials/:id/page-numbers", async (req, reply) => {
    const parsed = PageNumbersBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Give a PDF page and the book's page number printed on it." });
    const material = await library.setPageNumbers(req.params.id, parsed.data);
    if (!material) return reply.code(404).send({ error: "This book is not there any more." });
    return MaterialResponse.parse({ material });
  });

  app.delete<{ Params: { id: string } }>("/api/materials/:id", async (req, reply) => {
    if (!(await library.deleteMaterial(req.params.id))) return reply.code(404).send({ error: "This book is not there any more." });
    return reply.code(204).send();
  });

  /**
   * The book's PDF, for the browser's own viewer (open it with #page=N). Byte ranges are served, so the viewer
   * fetches only the pages it shows instead of the whole book.
   */
  app.get<{ Params: { id: string } }>("/api/materials/:id/file", async (req, reply) => {
    const material = await library.material(req.params.id);
    if (!material || material.status === "uploading") return reply.code(404).send({ error: "This book is not there any more." });
    const path = library.fileOf(material.id);
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return reply.code(404).send({ error: "This book's file is missing. Remove the book and add it again." });
    }
    const safeName = material.fileName.replace(/[^\w .()-]/g, "_");
    reply
      .header("Content-Type", "application/pdf")
      .header("Accept-Ranges", "bytes")
      .header("Content-Disposition", `inline; filename="${safeName}"`)
      .header("Cache-Control", "private, no-store");
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : size - 1;
      start = Math.max(0, start);
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        return reply.code(416).header("Content-Range", `bytes */${size}`).send();
      }
      reply.code(206).header("Content-Range", `bytes ${start}-${end}/${size}`).header("Content-Length", end - start + 1);
      return reply.send(createReadStream(path, { start, end }));
    }
    reply.header("Content-Length", size);
    return reply.send(createReadStream(path));
  });

  // ---------- Phase 1a slice 2 (16 Dec): syllabus to topics, and topics to pages ----------

  app.get<{ Params: { id: string } }>("/api/subjects/:id/syllabus", async (req, reply) => {
    const text = await library.syllabusText(req.params.id);
    if (text === null) return reply.code(404).send(gone);
    return SyllabusTextResponse.parse({ text });
  });

  /** A syllabus PDF: its text comes back for you to check before topics are made. The file is not kept. */
  app.post("/api/syllabus/read-pdf", { bodyLimit: MAX_SYLLABUS_BYTES }, async (req, reply) => {
    if (!req.headers["content-type"]?.startsWith("application/pdf")) return reply.code(415).send({ error: NOT_PDF });
    if (Number(req.headers["content-length"] ?? 0) > MAX_SYLLABUS_BYTES) return reply.code(413).send({ error: SYLLABUS_TOO_BIG });
    const path = library.tempFile();
    try {
      await receivePdf(req.body as AsyncIterable<Buffer>, path, MAX_SYLLABUS_BYTES, SYLLABUS_TOO_BIG);
      const { text, scanned } = await library.textOfPdf(path);
      if (scanned) return reply.code(400).send({ error: "This PDF has no text to read: it looks like a scan. Type or paste the syllabus instead." });
      return SyllabusTextResponse.parse({ text: text.slice(0, 30_000) });
    } catch (err) {
      if (err instanceof UploadError) return reply.code(err.message === SYLLABUS_TOO_BIG ? 413 : 400).send({ error: err.message });
      return reply.code(400).send({ error: "This PDF could not be read. Paste the syllabus text instead." });
    } finally {
      rmSync(path, { force: true });
    }
  });

  /** The syllabus as topics: one Sonnet call (billed). Replaces the topic list and its links. */
  app.post<{ Params: { id: string } }>("/api/subjects/:id/syllabus", async (req, reply) => {
    const parsed = SyllabusBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Paste the syllabus first (up to 30,000 characters)." });
    const subject = await library.subject(req.params.id);
    if (!subject) return reply.code(404).send(gone);
    try {
      const result = await provider.syllabusTopics({ subject: subject.name, text: parsed.data.text });
      await library.saveSyllabus(subject.id, parsed.data.text, result);
    } catch (err) {
      return shown(reply, err);
    }
    return subjectReply(subject.id);
  });

  app.put<{ Params: { id: string } }>("/api/subjects/:id/topics", async (req, reply) => {
    const parsed = TopicsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Every topic needs a name (up to 160 characters)." });
    if (!(await library.saveTopics(req.params.id, parsed.data.topics))) return reply.code(404).send(gone);
    return subjectReply(req.params.id);
  });

  /** Topics to pages: Haiku, one call per batch of pages (billed). Your own links stay. */
  app.post<{ Params: { id: string } }>("/api/subjects/:id/link", async (req, reply) => {
    if (!(await library.subject(req.params.id))) return reply.code(404).send(gone);
    const input = await library.linkInput(req.params.id);
    if (!input) return reply.code(400).send({ error: "Add the syllabus topics and at least one book that has been read, then link them." });
    const results: LinkResult[] = [];
    try {
      for (const batch of input.batches) results.push(await provider.linkTopics(batch));
    } catch (err) {
      return shown(reply, err);
    }
    await library.saveLinks(req.params.id, results, input.topicIds, input.pageOf);
    return subjectReply(req.params.id);
  });

  app.put<{ Params: { id: string } }>("/api/topics/:id/pages", async (req, reply) => {
    const parsed = TopicPagesBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Choose up to 40 pages." });
    try {
      const subjectId = await library.setTopicPages(req.params.id, parsed.data.pages);
      if (!subjectId) return reply.code(404).send({ error: "This topic is not there any more." });
      return subjectReply(subjectId);
    } catch (err) {
      if (err instanceof PageNotFoundError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  // ---------- Phase 1a slice 3 (16 Dec): search ----------

  /**
   * The best pages in a subject's books for some words. Free; with terms, Claude Haiku first adds the textbook terms
   * for the question (billed, a tiny amount). If that call fails, the student's own words are still searched.
   */
  app.post<{ Params: { id: string } }>("/api/subjects/:id/search", async (req, reply) => {
    const parsed = BookSearchBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Type some words to search for (up to 500 characters)." });
    const found = await library.searchIndex(req.params.id);
    if (!found) return reply.code(404).send(gone);
    const { query } = parsed.data;
    let terms: string[] | null = null;
    let termsError: string | null = null;
    let usage: { model: string | null; inputTokens: number; outputTokens: number; at: string } | null = null;
    if (parsed.data.terms && found.index.pages.length > 0) {
      const subject = await library.subject(req.params.id);
      try {
        const r = await provider.searchTerms({ subject: subject?.name ?? "", question: query });
        terms = r.terms;
        usage = { model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, at: new Date().toISOString() };
      } catch (err) {
        if (!(err instanceof ShownError)) throw err;
        termsError = err.message;
      }
    }
    const extra = (terms ?? []).join(", ");
    const hits = found.index.search(query, extra, 8).map(({ page, score }) => {
      const book = found.books.get(page.materialId)!;
      return {
        materialId: page.materialId,
        bookName: book.name,
        pdfPage: page.pdfPage,
        printedPage: printedPage(page.pdfPage, book.pageOffset),
        score: Math.round(score * 100) / 100,
        snippet: snippet(page.text, query, extra),
      };
    });
    return BookSearchResponse.parse({ hits, searched: found.index.pages.length, terms, termsError, usage });
  });
}
