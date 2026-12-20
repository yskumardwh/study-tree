import { randomUUID } from "node:crypto";
import { MapStore } from "./map-store.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CHECKS_TO_PASS } from "@study-tree/contracts";
import type { BookPageRef, CallUsage, Material, MaterialPage, PageNumbersBody, Subject, SubjectBody, SyllabusTopic, TopicPage, TopicPagesBody, TopicsBody } from "@study-tree/contracts";
import type { Db } from "./db.ts";
import { CoachStore } from "./coach-store.ts";
import { findPageOffset, findPdftotext, isPracticePage, looksScanned, printedPage, readPdf } from "./material.ts";
import type { LinkInput, LinkResult, SyllabusResult } from "./provider.ts";
import { PageIndex } from "./search.ts";
import { pageLabel, SEARCH_PAGES, SEARCH_SHARE, TOPIC_PAGES, type BookPage } from "./book.ts";
import {
  loadPageVectors, prepareState, preparePages, setSmartSearch, smartRank, smartSearchOn,
  type MeaningTools, type PageRef, type PrepareState,
} from "./smart-search.ts";
import { traced } from "./tracing.ts";

/** What found a question's pages: word search, or smarter search (Part B) with its weak-match signal. */
export interface FoundPages {
  pages: BookPage[];
  search: "words" | "smart";
  /** Smarter search only: the best page is a weak match (the books may not cover the question). */
  weak: boolean;
  /** Smarter search only: why it fell back to word search, when it did. */
  fallback?: string;
}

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
  has_syllabus: boolean; syllabus_usage: CallUsage | null; link_usage: CallUsage | null;
}
interface TopicRow {
  id: string; subject_id: string; unit: string | null; title: string; source: "ai" | "you"; status: SyllabusTopic["status"]; checks_right?: number;
}
interface TopicPageRow { topic_id: string; material_id: string; pdf_page: number; source: "ai" | "you"; page_offset: number | null }

/** Pages sent to Haiku in one linking call. */
export const LINK_BATCH = 150;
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

  /** Part B: the embedder and reranker for smarter search; null when there is no Voyage key (word search only). */
  private meaning: MeaningTools | null = null;
  /** Each subject's page vectors, kept until its books or vectors change. */
  private readonly vectorCache = new Map<string, { key: string; items: { item: PageRef; vector: Float32Array }[] }>();
  /** Subjects being prepared now, so a second request waits for the same run instead of paying twice. */
  private readonly preparing = new Map<string, Promise<{ embedded: number; tokens: number }>>();

  /** R5: the subject map's ideas and links. */
  readonly maps: MapStore;
  /** R6: the exam coach's setting, progress, plans and spend. */
  readonly coach: CoachStore;
  /** R6 step 7: the Google routes keep their own small table. */
  get database(): Db {
    return this.db;
  }

  constructor(
    private readonly db: Db,
    readonly dir: string,
    private readonly pdftotext: string = findPdftotext(),
  ) {
    mkdirSync(dir, { recursive: true });
    this.maps = new MapStore(db);
    this.coach = new CoachStore(db);
  }

  // ---------- R2 (19 Dec): the Check my answer switch, off until its evals pass ----------

  async myAnswerOn(): Promise<boolean> {
    const res = await this.db.query<{ value: string }>("SELECT value FROM settings WHERE key = 'check_my_answer'");
    return res.rows[0]?.value === "on";
  }

  async setMyAnswer(on: boolean): Promise<void> {
    await this.db.query(
      "INSERT INTO settings (key, value) VALUES ('check_my_answer', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [on ? "on" : "off"],
    );
  }

  // ---------- Part B (19 Dec): smarter search ----------

  useMeaning(tools: MeaningTools | null): void {
    this.meaning = tools;
    this.vectorCache.clear();
  }

  /** Whether smarter search can run (a Voyage key), whether it is on, and the model its vectors come from. */
  async smartSearch(): Promise<{ available: boolean; on: boolean; model: string | null }> {
    return { available: this.meaning !== null, on: await smartSearchOn(this.db), model: this.meaning?.embedder.model ?? null };
  }

  async setSmartSearch(on: boolean): Promise<void> {
    await setSmartSearch(this.db, on);
  }

  /** How much of a subject is prepared. Free. Null when the subject is not there or smarter search can't run. */
  async prepareState(subjectId: string): Promise<PrepareState | null> {
    if (!this.meaning || !(await this.subject(subjectId))) return null;
    return prepareState(this.db, subjectId, this.meaning.embedder.model);
  }

  /** Sends a subject's unprepared pages to the embedder (billed by Voyage; free inside its free tokens). */
  async prepare(subjectId: string): Promise<{ embedded: number; tokens: number } | null> {
    const tools = this.meaning;
    if (!tools || !(await this.subject(subjectId))) return null;
    const running = this.preparing.get(subjectId);
    if (running) return running;
    const run = preparePages(this.db, subjectId, tools.embedder).finally(() => {
      this.preparing.delete(subjectId);
      this.vectorCache.delete(subjectId);
    });
    this.preparing.set(subjectId, run);
    return run;
  }

  /** Waits for a subject being prepared (tests). */
  prepared(subjectId: string): Promise<unknown> {
    return this.preparing.get(subjectId) ?? Promise.resolve();
  }

  private async vectorsOf(subjectId: string, model: string, bookKey: string): Promise<{ item: PageRef; vector: Float32Array }[]> {
    const key = `${model}|${bookKey}`;
    const cached = this.vectorCache.get(subjectId);
    if (cached && cached.key === key) return cached.items;
    const items = await loadPageVectors(this.db, subjectId, model);
    this.vectorCache.set(subjectId, { key, items });
    return items;
  }

  /**
   * The best pages for a question. With smarter search on and the subject's books prepared: method E (word and
   * meaning search merged, then reranked). Otherwise, or when Voyage fails or is slow: word search, as before.
   */
  /** R1a: a "find pages" step in the trace, with what found them and the pages' labels. */
  readonly findPages = traced("find pages", this.findPagesNow.bind(this), {
    runType: "retriever",
    inputs: (_subjectId, question, terms = []) => ({ question, terms }),
    outputs: (r) => ({
      search: r.search, weak: r.weak, fallback: r.fallback ?? null,
      documents: r.pages.map((p) => ({ page_content: p.text.slice(0, 300), metadata: { label: p.label } })),
    }),
  });

  private async findPagesNow(subjectId: string, question: string, terms: string[] = [], limit = SEARCH_PAGES): Promise<FoundPages> {
    const words = async (fallback?: string): Promise<FoundPages> => ({
      pages: await this.searchPages(subjectId, question, terms, limit),
      search: "words",
      weak: false,
      ...(fallback ? { fallback } : {}),
    });
    const tools = this.meaning;
    if (!tools || !(await smartSearchOn(this.db))) return words();
    const found = await this.searchIndex(subjectId);
    if (!found) return words();
    const vectors = await this.vectorsOf(subjectId, tools.embedder.model, [...found.books.keys()].join(","));
    if (vectors.length === 0) return words("books not prepared");
    const byRef = new Map(found.index.pages.map((p) => [`${p.materialId}:${p.pdfPage}`, p]));
    const wordHits = found.index.search(question, terms.join(", "), 30).map(({ page, score }) => ({ ref: `${page.materialId}:${page.pdfPage}`, score }));
    let r;
    try {
      r = await smartRank({ question, wordHits, vectors, textOf: (ref) => byRef.get(ref)?.text ?? "", tools, limit });
    } catch (err) {
      return words(err instanceof Error && err.name === "TimeoutError" ? "Voyage took too long" : "Voyage did not answer");
    }
    const pages = r.refs.flatMap((ref) => {
      const page = byRef.get(ref);
      const book = page && found.books.get(page.materialId);
      return page && book ? [{ materialId: page.materialId, pdfPage: page.pdfPage, text: page.text, bookName: book.name, printedPage: printedPage(page.pdfPage, book.pageOffset) }] : [];
    });
    return { pages: labelled(pages), search: "smart", weak: r.weak };
  }

  /** The PDF of a book. The id is checked to be one of ours before any path is made from it. */
  fileOf(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Not a book id.");
    return join(this.dir, id, "book.pdf");
  }

  async subjects(): Promise<Subject[]> {
    const subjects = await this.db.query<SubjectRow>(
      `SELECT id, name, exam_kind, exam_name, numericals, created_at, syllabus_text IS NOT NULL AS has_syllabus,
              syllabus_usage, link_usage
       FROM subjects ORDER BY created_at, name`,
    );
    const materials = (await this.db.query<MaterialRow>(`${MATERIAL_SELECT} ORDER BY m.created_at, m.name`)).rows.map(toMaterial);
    const topics = (await this.db.query<TopicRow>("SELECT * FROM syllabus_topics ORDER BY subject_id, position")).rows;
    const links = (
      await this.db.query<TopicPageRow>(
        `SELECT tp.topic_id, tp.material_id, tp.pdf_page, tp.source, m.page_offset
         FROM topic_pages tp JOIN materials m ON m.id = tp.material_id ORDER BY tp.topic_id, tp.position, tp.pdf_page`,
      )
    ).rows;
    const pagesOf = new Map<string, TopicPage[]>();
    for (const l of links) {
      const list = pagesOf.get(l.topic_id) ?? [];
      list.push({ materialId: l.material_id, pdfPage: l.pdf_page, printedPage: printedPage(l.pdf_page, l.page_offset), source: l.source });
      pagesOf.set(l.topic_id, list);
    }
    return subjects.rows.map((s) => ({
      id: s.id, name: s.name, examKind: s.exam_kind, examName: s.exam_name, numericals: s.numericals,
      createdAt: s.created_at.toISOString(), materials: materials.filter((m) => m.subjectId === s.id),
      hasSyllabus: s.has_syllabus,
      topics: topics
        .filter((t) => t.subject_id === s.id)
        .map((t) => ({ id: t.id, unit: t.unit, title: t.title, source: t.source, status: t.status, pages: pagesOf.get(t.id) ?? [], checksRight: t.checks_right ?? 0 })),
      syllabusUsage: s.syllabus_usage,
      linkUsage: s.link_usage,
    }));
  }

  // ---------- Phase 1a slice 2 (16 Dec): syllabus topics and their pages ----------

  /** A temporary file for a PDF that is read once and removed (a syllabus). */
  tempFile(): string {
    const dir = join(this.dir, "tmp");
    mkdirSync(dir, { recursive: true });
    return join(dir, `${randomUUID()}.pdf`);
  }

  /** The text of a short PDF such as a syllabus: its first 60 pages, one after another. */
  async textOfPdf(file: string): Promise<{ text: string; scanned: boolean }> {
    const pages = await readPdf(this.pdftotext, file, 1, 60);
    return { text: pages.map((p) => p.text).filter(Boolean).join("\n\n"), scanned: looksScanned(pages) };
  }

  // ---------- Phase 1a slice 3 (16 Dec): search ----------

  /** Each subject's word index, kept until its set of read books changes. A book's pages never change once read. */
  private readonly indexes = new Map<string, { key: string; index: PageIndex; books: Map<string, Material> }>();

  /**
   * The word index for a subject's read books, without review and key-term pages, and the books by id (for names and
   * page numbers). Null when the subject is not there.
   */
  async searchIndex(subjectId: string): Promise<{ index: PageIndex; books: Map<string, Material> } | null> {
    if (!(await this.subject(subjectId))) return null;
    const ready = (await this.db.query<MaterialRow>(`${MATERIAL_SELECT} WHERE m.subject_id = $1 AND m.status = 'ready' ORDER BY m.created_at, m.id`, [subjectId])).rows.map(toMaterial);
    const books = new Map(ready.map((m) => [m.id, m]));
    const key = ready.map((m) => m.id).join(",");
    const cached = this.indexes.get(subjectId);
    if (cached && cached.key === key) return { index: cached.index, books };
    const pages = ready.length
      ? (
          await this.db.query<{ material_id: string; pdf_page: number; text: string }>(
            `SELECT material_id, pdf_page, text FROM material_pages WHERE material_id = ANY($1::text[]) AND NOT practice ORDER BY material_id, pdf_page`,
            [ready.map((m) => m.id)],
          )
        ).rows.map((r) => ({ materialId: r.material_id, pdfPage: r.pdf_page, text: r.text }))
      : [];
    const index = new PageIndex(pages);
    this.indexes.set(subjectId, { key, index, books });
    return { index, books };
  }

  // ---------- Phase 1a slice 4 (16 Dec): teaching from the books ----------

  /** A syllabus topic with its subject, or null when it is not there. */
  async topicInfo(topicId: string): Promise<{ id: string; title: string; unit: string | null; subjectId: string; subjectName: string } | null> {
    const res = await this.db.query<{ id: string; title: string; unit: string | null; subject_id: string; name: string }>(
      "SELECT t.id, t.title, t.unit, t.subject_id, s.name FROM syllabus_topics t JOIN subjects s ON s.id = t.subject_id WHERE t.id = $1",
      [topicId],
    );
    const r = res.rows[0];
    return r ? { id: r.id, title: r.title, unit: r.unit, subjectId: r.subject_id, subjectName: r.name } : null;
  }

  /** The topic's linked pages with their text, in the order shown (your own first), at most `limit`. */
  async topicPages(topicId: string, limit = TOPIC_PAGES): Promise<BookPage[]> {
    const res = await this.db.query<{ material_id: string; pdf_page: number; text: string; name: string; page_offset: number | null }>(
      `SELECT tp.material_id, tp.pdf_page, mp.text, m.name, m.page_offset
         FROM topic_pages tp
         JOIN material_pages mp ON mp.material_id = tp.material_id AND mp.pdf_page = tp.pdf_page
         JOIN materials m ON m.id = tp.material_id
        WHERE tp.topic_id = $1 AND m.status = 'ready'
        ORDER BY (tp.source = 'you') DESC, tp.position, tp.material_id, tp.pdf_page
        LIMIT $2`,
      [topicId, limit],
    );
    return labelled(res.rows.map((r) => ({ materialId: r.material_id, pdfPage: r.pdf_page, text: r.text, bookName: r.name, printedPage: printedPage(r.pdf_page, r.page_offset) })));
  }

  /** The best pages for a question (slice 3 search), with extra terms at a lower weight. Weak matches are left out. */
  async searchPages(subjectId: string, question: string, terms: string[] = [], limit = SEARCH_PAGES): Promise<BookPage[]> {
    const found = await this.searchIndex(subjectId);
    if (!found) return [];
    const hits = found.index.search(question, terms.join(", "), limit);
    const best = hits[0]?.score ?? 0;
    return labelled(
      hits
        .filter((h) => h.score >= best * SEARCH_SHARE)
        .map(({ page }) => {
          const book = found.books.get(page.materialId)!;
          return { materialId: page.materialId, pdfPage: page.pdfPage, text: page.text, bookName: book.name, printedPage: printedPage(page.pdfPage, book.pageOffset) };
        }),
    );
  }

  /** The same pages again (Explain better), by their references, with their labels kept. Removed books drop out. */
  async pagesOf(refs: BookPageRef[]): Promise<BookPage[]> {
    const out: BookPage[] = [];
    for (const ref of refs) {
      const res = await this.db.query<{ text: string }>(
        "SELECT mp.text FROM material_pages mp JOIN materials m ON m.id = mp.material_id WHERE mp.material_id = $1 AND mp.pdf_page = $2 AND m.status = 'ready'",
        [ref.materialId, ref.pdfPage],
      );
      if (res.rows[0]) out.push({ ...ref, text: res.rows[0].text });
    }
    return out;
  }

  /** A topic that has been taught. Never moves a topic back. */
  async markTaught(topicId: string): Promise<void> {
    await this.advance(topicId, "taught");
  }

  /**
   * Phase 1a slice 5 (16 Dec): progress only moves forward: not started, taught, checked, revised.
   * A topic checked before it was taught (a quiz first) still counts as checked.
   */
  async advance(topicId: string, status: SyllabusTopic["status"]): Promise<SyllabusTopic["status"] | null> {
    const rank = TOPIC_RANK.indexOf(status);
    const res = await this.db.query<{ status: SyllabusTopic["status"] }>(
      // R6: the first time a topic is learned (taught, or checked/revised first) is kept for spaced revision.
      `UPDATE syllabus_topics SET status = CASE WHEN array_position($3::text[], status) < $2 + 1 THEN $4 ELSE status END,
          taught_at = CASE WHEN taught_at IS NULL AND $2 >= 1 THEN now() ELSE taught_at END
        WHERE id = $1 RETURNING status`,
      [topicId, rank, TOPIC_RANK, status],
    );
    return res.rows[0]?.status ?? null;
  }

  /** A Check yourself answer in one of the topic's chats. Enough right answers mark it checked. */
  async recordCheck(topicId: string, right: boolean): Promise<{ status: SyllabusTopic["status"]; checksRight: number } | null> {
    const res = await this.db.query<{ checks_right: number }>(
      "UPDATE syllabus_topics SET checks_right = checks_right + $2 WHERE id = $1 RETURNING checks_right",
      [topicId, right ? 1 : 0],
    );
    const row = res.rows[0];
    if (!row) return null;
    const status = row.checks_right >= CHECKS_TO_PASS ? await this.advance(topicId, "checked") : await this.statusOf(topicId);
    return { status: status!, checksRight: row.checks_right };
  }

  private async statusOf(topicId: string): Promise<SyllabusTopic["status"] | null> {
    const res = await this.db.query<{ status: SyllabusTopic["status"] }>("SELECT status FROM syllabus_topics WHERE id = $1", [topicId]);
    return res.rows[0]?.status ?? null;
  }

  async syllabusText(subjectId: string): Promise<string | null> {
    const res = await this.db.query<{ syllabus_text: string | null }>("SELECT syllabus_text FROM subjects WHERE id = $1", [subjectId]);
    return res.rows[0] ? (res.rows[0].syllabus_text ?? "") : null;
  }

  /** A new topic list from the syllabus replaces the old one (and its links). */
  async saveSyllabus(subjectId: string, text: string, result: SyllabusResult): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query("UPDATE subjects SET syllabus_text = $2, syllabus_usage = $3 WHERE id = $1", [subjectId, text, usageOf(result)]);
      await tx.query("DELETE FROM syllabus_topics WHERE subject_id = $1", [subjectId]);
      let i = 0;
      for (const t of result.topics) {
        await tx.query("INSERT INTO syllabus_topics (id, subject_id, position, unit, title, source) VALUES ($1, $2, $3, $4, $5, 'ai')", [
          randomUUID(), subjectId, i++, t.unit, t.title,
        ]);
      }
    });
  }

  /**
   * Your edited list, in order (see TopicsBody). A changed title or unit becomes yours. Merged or split topics take
   * the pages of the topics named in `from`. Topics left out are removed, with their links.
   */
  async saveTopics(subjectId: string, items: TopicsBody["topics"]): Promise<boolean> {
    if (!(await this.subject(subjectId))) return false;
    await this.db.transaction(async (tx) => {
      const old = new Map(
        (await tx.query<TopicRow>("SELECT * FROM syllabus_topics WHERE subject_id = $1", [subjectId])).rows.map((t) => [t.id, t]),
      );
      const kept = new Set<string>();
      let i = 0;
      for (const item of items) {
        const unit = item.unit?.trim() || null;
        const before = item.id ? old.get(item.id) : undefined;
        let id: string;
        if (before && !kept.has(before.id)) {
          id = before.id;
          const changed = before.title !== item.title || before.unit !== unit;
          await tx.query("UPDATE syllabus_topics SET position = $2, unit = $3, title = $4, source = $5 WHERE id = $1", [
            id, i++, unit, item.title, changed ? "you" : before.source,
          ]);
        } else {
          id = randomUUID();
          await tx.query("INSERT INTO syllabus_topics (id, subject_id, position, unit, title, source) VALUES ($1, $2, $3, $4, $5, 'you')", [
            id, subjectId, i++, unit, item.title,
          ]);
        }
        kept.add(id);
        for (const from of item.from ?? []) {
          if (from === id || !old.has(from)) continue;
          await tx.query(
            `INSERT INTO topic_pages (topic_id, material_id, pdf_page, position, source)
             SELECT $1, material_id, pdf_page, position + 1000, source FROM topic_pages WHERE topic_id = $2
             ON CONFLICT DO NOTHING`,
            [id, from],
          );
        }
      }
      for (const id of old.keys()) if (!kept.has(id)) await tx.query("DELETE FROM syllabus_topics WHERE id = $1", [id]);
    });
    return true;
  }

  /**
   * What Haiku needs to link topics to pages: the topics, and each teaching page of the subject's ready books as a
   * short summary (its headings and first lines), numbered. Practice pages are left out. Split into batches.
   */
  async linkInput(subjectId: string): Promise<{ batches: LinkInput[]; topicIds: string[]; pageOf: Map<number, { materialId: string; pdfPage: number }> } | null> {
    const subject = await this.subject(subjectId);
    if (!subject || subject.topics.length === 0) return null;
    const ready = subject.materials.filter((m) => m.status === "ready");
    if (ready.length === 0) return null;
    const topics = subject.topics.map((t, i) => ({ n: i + 1, unit: t.unit, title: t.title }));
    const pageOf = new Map<number, { materialId: string; pdfPage: number }>();
    const pages: LinkInput["pages"] = [];
    for (const m of ready) {
      const rows = await this.db.query<{ pdf_page: number; text: string }>(
        "SELECT pdf_page, text FROM material_pages WHERE material_id = $1 AND NOT practice ORDER BY pdf_page",
        [m.id],
      );
      for (const r of rows.rows) {
        if (!r.text.trim()) continue;
        const n = pages.length + 1;
        pageOf.set(n, { materialId: m.id, pdfPage: r.pdf_page });
        const printed = printedPage(r.pdf_page, m.pageOffset);
        pages.push({ n, label: `${m.name}, ${printed === null ? `PDF page ${r.pdf_page}` : `page ${printed}`}`, digest: pageDigest(r.text) });
      }
    }
    if (pages.length === 0) return null;
    const batches: LinkInput[] = [];
    for (let i = 0; i < pages.length; i += LINK_BATCH) batches.push({ topics, pages: pages.slice(i, i + LINK_BATCH) });
    return { batches, topicIds: subject.topics.map((t) => t.id), pageOf };
  }

  /**
   * Replaces Claude's links (yours stay). Topic numbers are positions in topicIds, as sent; a topic removed in the
   * meantime is skipped.
   */
  async saveLinks(
    subjectId: string, results: LinkResult[], topicIds: string[], pageOf: Map<number, { materialId: string; pdfPage: number }>,
  ): Promise<void> {
    if (!(await this.subject(subjectId))) return;
    const total = results.reduce(
      (u, r) => ({ model: r.model ?? u.model, inputTokens: u.inputTokens + r.inputTokens, outputTokens: u.outputTokens + r.outputTokens }),
      { model: null as string | null, inputTokens: 0, outputTokens: 0 },
    );
    await this.db.transaction(async (tx) => {
      await tx.query(
        "DELETE FROM topic_pages WHERE source = 'ai' AND topic_id IN (SELECT id FROM syllabus_topics WHERE subject_id = $1)",
        [subjectId],
      );
      for (const r of results) {
        for (const link of r.links) {
          const topicId = topicIds[link.topic - 1];
          if (!topicId) continue;
          const still = await tx.query("SELECT 1 FROM syllabus_topics WHERE id = $1", [topicId]);
          if (still.rows.length === 0) continue;
          let i = 0;
          for (const n of link.pages) {
            const page = pageOf.get(n);
            if (!page) continue;
            await tx.query(
              `INSERT INTO topic_pages (topic_id, material_id, pdf_page, position, source) VALUES ($1, $2, $3, $4, 'ai')
               ON CONFLICT DO NOTHING`,
              [topicId, page.materialId, page.pdfPage, 100 + i++],
            );
          }
        }
      }
      await tx.query("UPDATE subjects SET link_usage = $2 WHERE id = $1", [subjectId, { ...total, at: new Date().toISOString() }]);
    });
  }

  /** The pages you chose for a topic, in order; they replace its links. Returns the topic's subject, or null. */
  async setTopicPages(topicId: string, pages: TopicPagesBody["pages"]): Promise<string | null> {
    const topic = await this.db.query<{ subject_id: string }>("SELECT subject_id FROM syllabus_topics WHERE id = $1", [topicId]);
    const subjectId = topic.rows[0]?.subject_id;
    if (!subjectId) return null;
    await this.db.transaction(async (tx) => {
      await tx.query("DELETE FROM topic_pages WHERE topic_id = $1", [topicId]);
      let i = 0;
      for (const p of pages) {
        // Only pages of this subject's own books.
        const ok = await tx.query(
          "SELECT 1 FROM material_pages mp JOIN materials m ON m.id = mp.material_id WHERE mp.material_id = $1 AND mp.pdf_page = $2 AND m.subject_id = $3",
          [p.materialId, p.pdfPage, subjectId],
        );
        if (ok.rows.length === 0) throw new PageNotFoundError(p.pdfPage);
        await tx.query(
          "INSERT INTO topic_pages (topic_id, material_id, pdf_page, position, source) VALUES ($1, $2, $3, $4, 'you') ON CONFLICT DO NOTHING",
          [topicId, p.materialId, p.pdfPage, i++],
        );
      }
    });
    return subjectId;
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
    const run = this.read(id)
      .then(() => this.prepareIfOn(id))
      .finally(() => this.reading.delete(id));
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

  /** Part B: with smarter search on, a newly read book is prepared at once. A failure leaves it for the Prepare button. */
  private async prepareIfOn(id: string): Promise<void> {
    if (!this.meaning || !(await smartSearchOn(this.db))) return;
    const m = await this.material(id);
    if (m?.status !== "ready") return;
    await this.prepare(m.subjectId)?.catch((err: unknown) => console.error("preparing for smarter search failed", err));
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

/** A page you chose for a topic is not one of the subject's pages. */
export class PageNotFoundError extends Error {
  constructor(readonly pdfPage: number) {
    super(`PDF page ${pdfPage} is not in this subject's books.`);
  }
}

const usageOf = (r: { model: string | null; inputTokens: number; outputTokens: number }): CallUsage => ({
  model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, at: new Date().toISOString(),
});

/**
 * A page in a few words, for linking: the lines that look like headings (short, no full stop), then the start of
 * the text. About 100 tokens a page, so a whole book costs Haiku about a cent.
 */
export function pageDigest(text: string): string {
  const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const heads = lines
    .filter((l) => l.length >= 4 && l.length <= 70 && /[A-Za-z]{3}/.test(l) && !/[.,;:]$/.test(l) && !/^\d+$/.test(l))
    .slice(0, 6);
  const start = lines.join(" ").slice(0, 260);
  return `${heads.join(" | ")} || ${start}`.slice(0, 480);
}

/** Pages with their cite labels; two pages that would share a label get the PDF page added, so each is unique. */
function labelled(pages: Omit<BookPage, "label">[]): BookPage[] {
  const seen = new Set<string>();
  return pages.map((p) => {
    let label = pageLabel(p.bookName, p.pdfPage, p.printedPage);
    if (seen.has(label)) label = `${label} (PDF ${p.pdfPage})`;
    seen.add(label);
    return { ...p, label };
  });
}

/** Topic progress, in order. */
const TOPIC_RANK: SyllabusTopic["status"][] = ["not_started", "taught", "checked", "revised"];
