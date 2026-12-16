import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Material, MaterialPage, PageNumbersBody, Subject, SubjectBody } from "@study-tree/contracts";
import type { Db } from "./db.ts";
import { findPageOffset, findPdftotext, isPracticePage, looksScanned, printedPage, readPdf } from "./material.ts";

/**
 * Phase 1a slice 1 (16 Dec): subjects, the books added to them, and their pages.
 * Kept apart from Store because it also owns files on disk: each book's PDF is MATERIAL_DIR/<book id>/book.pdf.
 * Books are not in the database backups (they can be large); their page text is.
 */

/** MATERIAL_DIR if set; beside the database folder otherwise (data/material); a fresh temporary folder for an in-memory database. */
export function materialDirFrom(env: NodeJS.ProcessEnv, dataDir: string): string {
  const set = env.MATERIAL_DIR?.trim();
  if (set) return resolve(set);
  if (dataDir === "memory") return mkdtempSync(join(tmpdir(), "study-tree-material-"));
  return join(dirname(resolve(dataDir)), "material");
}

interface SubjectRow {
  id: string; name: string; exam_kind: "university" | "competitive"; exam_name: string | null; numericals: boolean; created_at: Date;
}
interface MaterialRow {
  id: string; subject_id: string; name: string; file_name: string; bytes: string | number;
  page_from: number | null; page_to: number | null; status: Material["status"]; error: string | null;
  page_offset: number | null; offset_source: "found" | "you" | null; created_at: Date;
  page_count: string | number; practice_pages: string | number; first_pdf_page: number | null; last_pdf_page: number | null;
}

const MATERIAL_SELECT = `
  SELECT m.*, COALESCE(p.page_count, 0) AS page_count, COALESCE(p.practice_pages, 0) AS practice_pages,
         p.first_pdf_page, p.last_pdf_page
  FROM materials m
  LEFT JOIN (
    SELECT material_id, count(*) AS page_count, count(*) FILTER (WHERE practice) AS practice_pages,
           min(pdf_page) AS first_pdf_page, max(pdf_page) AS last_pdf_page
    FROM material_pages GROUP BY material_id
  ) p ON p.material_id = m.id`;

const toMaterial = (r: MaterialRow): Material => ({
  id: r.id, subjectId: r.subject_id, name: r.name, fileName: r.file_name, bytes: Number(r.bytes),
  pageFrom: r.page_from, pageTo: r.page_to, status: r.status, error: r.error,
  pageCount: Number(r.page_count), practicePages: Number(r.practice_pages),
  firstPdfPage: r.first_pdf_page, lastPdfPage: r.last_pdf_page,
  pageOffset: r.page_offset, offsetSource: r.offset_source, createdAt: r.created_at.toISOString(),
});

/** What the student sees when a book could not be read. */
export const SCANNED_MESSAGE =
  "This looks like a scanned book: its pages are pictures, with no text to read. Scanned books and phone photos come in a later version.";
export const STOPPED_MESSAGE = "Reading stopped when the app closed. Remove this book and add it again.";

export class Library {
  /** Books being read now, so tests (and shutdown) can wait for them. */
  private readonly reading = new Map<string, Promise<void>>();

  constructor(
    private readonly db: Db,
    readonly dir: string,
    private readonly pdftotext: string = findPdftotext(),
  ) {
    mkdirSync(dir, { recursive: true });
  }

  /** The PDF of a book. The id is checked to be one of ours before any path is made from it. */
  fileOf(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Not a book id.");
    return join(this.dir, id, "book.pdf");
  }

  async subjects(): Promise<Subject[]> {
    const subjects = await this.db.query<SubjectRow>("SELECT * FROM subjects ORDER BY created_at, name");
    const materials = (await this.db.query<MaterialRow>(`${MATERIAL_SELECT} ORDER BY m.created_at, m.name`)).rows.map(toMaterial);
    return subjects.rows.map((s) => ({
      id: s.id, name: s.name, examKind: s.exam_kind, examName: s.exam_name, numericals: s.numericals,
      createdAt: s.created_at.toISOString(), materials: materials.filter((m) => m.subjectId === s.id),
    }));
  }

  async subject(id: string): Promise<Subject | null> {
    return (await this.subjects()).find((s) => s.id === id) ?? null;
  }

  async createSubject(body: SubjectBody): Promise<Subject> {
    const id = randomUUID();
    await this.db.query("INSERT INTO subjects (id, name, exam_kind, exam_name, numericals) VALUES ($1, $2, $3, $4, $5)", [
      id, body.name, body.examKind, body.examName || null, body.numericals ?? false,
    ]);
    return (await this.subject(id))!;
  }

  async updateSubject(id: string, body: SubjectBody): Promise<Subject | null> {
    const res = await this.db.query("UPDATE subjects SET name = $2, exam_kind = $3, exam_name = $4, numericals = $5 WHERE id = $1", [
      id, body.name, body.examKind, body.examName || null, body.numericals ?? false,
    ]);
    return res.affectedRows ? this.subject(id) : null;
  }

  /** Removes the subject, its books' pages and their PDF files. */
  async deleteSubject(id: string): Promise<boolean> {
    const books = await this.db.query<{ id: string }>("SELECT id FROM materials WHERE subject_id = $1", [id]);
    const res = await this.db.query("DELETE FROM subjects WHERE id = $1", [id]);
    for (const b of books.rows) this.removeFiles(b.id);
    return (res.affectedRows ?? 0) > 0;
  }

  async material(id: string): Promise<Material | null> {
    const res = await this.db.query<MaterialRow>(`${MATERIAL_SELECT} WHERE m.id = $1`, [id]);
    return res.rows[0] ? toMaterial(res.rows[0]) : null;
  }

  /** Step 1 of adding a book: the row, while the PDF is being saved. */
  async startMaterial(subjectId: string, name: string, fileName: string, from?: number, to?: number): Promise<Material> {
    const id = randomUUID();
    await this.db.query(
      "INSERT INTO materials (id, subject_id, name, file_name, page_from, page_to, status) VALUES ($1, $2, $3, $4, $5, $6, 'uploading')",
      [id, subjectId, name, fileName, from ?? null, to ?? null],
    );
    mkdirSync(dirname(this.fileOf(id)), { recursive: true });
    return (await this.material(id))!;
  }

  /** Step 2: the PDF is saved; read its pages in the background. */
  async saved(id: string, bytes: number): Promise<Material> {
    await this.db.query("UPDATE materials SET bytes = $2, status = 'reading' WHERE id = $1", [id, bytes]);
    const run = this.read(id).finally(() => this.reading.delete(id));
    this.reading.set(id, run);
    return (await this.material(id))!;
  }

  /** Saving failed or was refused: forget the book and its file. */
  async discard(id: string): Promise<void> {
    await this.db.query("DELETE FROM materials WHERE id = $1", [id]);
    this.removeFiles(id);
  }

  /** Resolves when the book has been read (or failed). */
  settled(id: string): Promise<void> {
    return this.reading.get(id) ?? Promise.resolve();
  }

  private async read(id: string): Promise<void> {
    const m = await this.material(id);
    if (!m) return;
    try {
      const pages = await readPdf(this.pdftotext, this.fileOf(id), m.pageFrom ?? undefined, m.pageTo ?? undefined);
      if (looksScanned(pages)) {
        await this.db.query("UPDATE materials SET status = 'scanned', error = $2 WHERE id = $1", [id, SCANNED_MESSAGE]);
        return;
      }
      const { offset } = findPageOffset(pages);
      await this.db.transaction(async (tx) => {
        for (const p of pages) {
          await tx.query("INSERT INTO material_pages (material_id, pdf_page, text, practice) VALUES ($1, $2, $3, $4)", [
            id, p.pdfPage, p.text, isPracticePage(p.text),
          ]);
        }
        await tx.query("UPDATE materials SET status = 'ready', error = NULL, page_offset = $2, offset_source = $3 WHERE id = $1", [
          id, offset, offset === null ? null : "found",
        ]);
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      await this.db.query("UPDATE materials SET status = 'failed', error = $2 WHERE id = $1", [
        id, `The book could not be read. ${why.slice(0, 300)}`,
      ]);
    }
  }

  async pages(id: string): Promise<{ material: Material; pages: MaterialPage[] } | null> {
    const material = await this.material(id);
    if (!material) return null;
    const res = await this.db.query<{ pdf_page: number; text: string; practice: boolean }>(
      "SELECT pdf_page, text, practice FROM material_pages WHERE material_id = $1 ORDER BY pdf_page",
      [id],
    );
    return {
      material,
      pages: res.rows.map((p) => ({
        pdfPage: p.pdf_page,
        printedPage: printedPage(p.pdf_page, material.pageOffset),
        practice: p.practice,
        preview: preview(p.text),
      })),
    };
  }

  /** "PDF page 17 is the book's page 1": sets the offset for the whole book. */
  async setPageNumbers(id: string, body: PageNumbersBody): Promise<Material | null> {
    const res = await this.db.query("UPDATE materials SET page_offset = $2, offset_source = 'you' WHERE id = $1", [
      id, body.printedPage - body.pdfPage,
    ]);
    return res.affectedRows ? this.material(id) : null;
  }

  async deleteMaterial(id: string): Promise<boolean> {
    const res = await this.db.query("DELETE FROM materials WHERE id = $1", [id]);
    this.removeFiles(id);
    return (res.affectedRows ?? 0) > 0;
  }

  /** At start-up: a book left half-saved or half-read when the app closed is marked, so it never looks ready. */
  async recover(): Promise<void> {
    await this.db.query("UPDATE materials SET status = 'failed', error = $1 WHERE status IN ('uploading', 'reading')", [STOPPED_MESSAGE]);
  }

  /** Waits for books being read, before the database closes. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.reading.values()]);
  }

  private removeFiles(id: string): void {
    try {
      rmSync(dirname(this.fileOf(id)), { recursive: true, force: true });
    } catch {
      // A file still open elsewhere is removed on a later delete or by hand; the book is gone from the app either way.
    }
  }
}

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 88).trimEnd()}…` : flat;
}
