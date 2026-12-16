import { createReadStream, statSync } from "node:fs";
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
} from "@study-tree/contracts";
import type { Library } from "./library.ts";

/** The biggest PDF accepted. The OpenStax Anatomy and Physiology book is about 476 MB. */
export const MAX_BOOK_BYTES = 1024 * 1024 * 1024;

const TOO_BIG = "This file is over 1 GB. Choose a smaller PDF, or split the book into parts.";
const NOT_PDF = "This file is not a PDF. Choose a PDF of the book.";

class UploadError extends Error {}

/**
 * Phase 1a slice 1 (16 Dec): subjects and books. Registered in their own scope, so the PDF upload's raw body
 * handling applies to these routes only.
 */
export async function libraryRoutes(app: FastifyInstance, opts: { library: Library }): Promise<void> {
  const { library } = opts;

  // A PDF arrives as the raw request body and is streamed straight to disk, never held in memory.
  app.addContentTypeParser("application/pdf", (_req, payload, done) => done(null, payload));

  app.get("/api/library", async () => LibraryResponse.parse({ subjects: await library.subjects() }));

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
      let bytes = 0;
      let head = Buffer.alloc(0);
      try {
        // Chunk by chunk, so a wrong file is stopped at its first bytes. Leaving the loop early (throw) ends the upload
        // without waiting for the rest of it.
        const out = await open(library.fileOf(material.id), "w");
        try {
          for await (const chunk of req.body as AsyncIterable<Buffer>) {
            bytes += chunk.length;
            if (head.length < 5) head = Buffer.concat([head, chunk]).subarray(0, 5);
            if (head.length >= 5 && head.toString("latin1") !== "%PDF-") throw new UploadError(NOT_PDF);
            if (bytes > MAX_BOOK_BYTES) throw new UploadError(TOO_BIG);
            await out.write(chunk);
          }
        } finally {
          await out.close();
        }
        if (head.toString("latin1") !== "%PDF-") throw new UploadError(NOT_PDF);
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
}
