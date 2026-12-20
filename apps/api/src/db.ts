import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

/**
 * Data lives in PGlite: real Postgres in a local folder. The same SQL and migrations
 * will run on cloud Postgres for the learner version (proposal 3a, 4b).
 * Migrations only: never change the schema by hand. Append, never edit, entries below.
 */
const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
      CREATE TABLE conversations (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE threads (
        id                TEXT PRIMARY KEY,
        conversation_id   TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        kind              TEXT NOT NULL CHECK (kind IN ('main', 'branch')),
        parent_thread_id  TEXT REFERENCES threads(id) ON DELETE CASCADE,
        anchor            JSONB,
        title             TEXT NOT NULL,
        topic             TEXT,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_opened_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_revised_at   TIMESTAMPTZ
      );
      CREATE TABLE messages (
        id             TEXT PRIMARY KEY,
        thread_id      TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role           TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content        TEXT NOT NULL,
        status         TEXT NOT NULL CHECK (status IN ('complete', 'interrupted', 'failed')),
        model          TEXT,
        input_tokens   INTEGER,
        output_tokens  INTEGER,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX messages_thread_idx ON messages (thread_id, created_at);
      CREATE INDEX threads_conversation_idx ON threads (conversation_id);
    `,
  },
  {
    // UI pass 2 (10 Dec): Claude names a chat and picks its emoji (4a); chats can be pinned (8c).
    // title_source: auto (from the first question), ai (named by Claude), user (renamed by you; never changed again).
    id: 2,
    sql: `
      ALTER TABLE conversations ADD COLUMN emoji TEXT;
      ALTER TABLE conversations ADD COLUMN title_source TEXT NOT NULL DEFAULT 'auto'
        CHECK (title_source IN ('auto', 'ai', 'user'));
      ALTER TABLE conversations ADD COLUMN pinned BOOLEAN NOT NULL DEFAULT false;
    `,
  },
  {
    // Step 5 (F5): "What I learned". One row per branch; the topic tag lives on threads.topic (already there).
    // from_message_id: the branch's last message when the points were made, so the app can offer "Make again".
    id: 3,
    sql: `
      CREATE TABLE key_points (
        thread_id        TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        points           JSONB NOT NULL,
        from_message_id  TEXT NOT NULL,
        model            TEXT,
        input_tokens     INTEGER,
        output_tokens    INTEGER,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `,
  },
  {
    // Branch names (11 Dec): a name you typed is kept as it is; an automatic one may be shown with its words.
    id: 4,
    sql: `
      ALTER TABLE threads ADD COLUMN title_source TEXT NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto','user'));
    `,
  },
  {
    // Main page E (11 Dec): your own notes on words in a main-chat answer. They go when the answer goes.
    id: 5,
    sql: `
      CREATE TABLE notes (
        id               TEXT PRIMARY KEY,
        conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id       TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        start_at         INTEGER NOT NULL,
        end_at           INTEGER NOT NULL,
        quote            TEXT NOT NULL,
        body             TEXT NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX notes_conversation_idx ON notes (conversation_id);
    `,
  },
  {
    // Personas (11 Dec): who answers in each chat, your goal for it, your own personas, and About you.
    // Built-in personas live in the code; a chat or answer may name one of them or one of yours.
    id: 6,
    sql: `
      ALTER TABLE conversations ADD COLUMN persona_id TEXT NOT NULL DEFAULT 'teacher';
      ALTER TABLE conversations ADD COLUMN goal TEXT;
      ALTER TABLE conversations ADD COLUMN use_background BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE messages ADD COLUMN persona_id TEXT;
      CREATE TABLE personas (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        emoji       TEXT NOT NULL,
        role        TEXT NOT NULL,
        how         TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE settings (
        key    TEXT PRIMARY KEY,
        value  TEXT NOT NULL
      );
    `,
  },
  {
    // Bring back to main and What Claude saw (12 Dec).
    id: 7,
    sql: `
      ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'brought'));
      ALTER TABLE notes ADD COLUMN branch_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL;
      CREATE UNIQUE INDEX notes_brought_once ON notes (branch_thread_id) WHERE kind = 'brought' AND branch_thread_id IS NOT NULL;
      ALTER TABLE messages ADD COLUMN context_info JSONB;
    `,
  },
  {
    // Answer again keeps the old answer (13 Dec): the shown version stays in messages (same id, so side chats,
    // notes and highlights keep their place); the others wait here, with the question they answered.
    id: 8,
    sql: `
      ALTER TABLE messages ADD COLUMN version_no INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE answer_versions (
        message_id     TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        n              INTEGER NOT NULL,
        question       TEXT,
        content        TEXT NOT NULL,
        status         TEXT NOT NULL,
        model          TEXT,
        input_tokens   INTEGER,
        output_tokens  INTEGER,
        persona_id     TEXT,
        context_info   JSONB,
        created_at     TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (message_id, n)
      );
    `,
  },
  {
    // Topics dashboard (13 Dec): a chat's topic, from Claude's naming call or from you.
    id: 9,
    sql: `
      ALTER TABLE conversations ADD COLUMN topic TEXT;
      ALTER TABLE conversations ADD COLUMN topic_source TEXT CHECK (topic_source IN ('ai', 'user'));
    `,
  },
  {
    // Notes (13 Dec): "What I learned" as a note with fixed headings. Old rows keep these empty.
    id: 10,
    sql: `
      ALTER TABLE key_points ADD COLUMN gist TEXT;
      ALTER TABLE key_points ADD COLUMN exact JSONB;
      ALTER TABLE key_points ADD COLUMN still_open JSONB;
      ALTER TABLE key_points ADD COLUMN not_found JSONB;
      ALTER TABLE key_points ADD COLUMN from_threads JSONB;
    `,
  },
  {
    // Long chats (13 Dec): a running note per chat or side chat. covers_through_id: the last message folded in.
    // Tokens add up over every update, for the chat's cost.
    id: 11,
    sql: `
      CREATE TABLE running_notes (
        thread_id          TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        gist               TEXT NOT NULL DEFAULT '',
        points             JSONB NOT NULL DEFAULT '[]',
        exact              JSONB NOT NULL DEFAULT '[]',
        still_open         JSONB NOT NULL DEFAULT '[]',
        not_found          JSONB NOT NULL DEFAULT '[]',
        covers_through_id  TEXT NOT NULL,
        covers_questions   INTEGER NOT NULL,
        edited             BOOLEAN NOT NULL DEFAULT false,
        model              TEXT,
        input_tokens       INTEGER,
        output_tokens      INTEGER,
        updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `,
  },
  {
    // Web search (13 Dec): a switch per chat, off by default.
    id: 12,
    sql: `ALTER TABLE conversations ADD COLUMN web_search BOOLEAN NOT NULL DEFAULT false;`,
  },
  {
    // Phase 1a slice 1 (16 Dec): your subjects, the books you add to each, and the text of each page read.
    // A book's PDF stays on disk (MATERIAL_DIR); only its page text is in the database.
    // page_offset: printed page = PDF page + offset (found by the app, or set by you). Practice pages are skipped by search.
    id: 13,
    sql: `
      CREATE TABLE subjects (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        exam_kind   TEXT NOT NULL CHECK (exam_kind IN ('university', 'competitive')),
        exam_name   TEXT,
        numericals  BOOLEAN NOT NULL DEFAULT false,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE materials (
        id             TEXT PRIMARY KEY,
        subject_id     TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        name           TEXT NOT NULL,
        file_name      TEXT NOT NULL,
        bytes          BIGINT NOT NULL DEFAULT 0,
        page_from      INTEGER,
        page_to        INTEGER,
        status         TEXT NOT NULL CHECK (status IN ('uploading', 'reading', 'ready', 'scanned', 'failed')),
        error          TEXT,
        page_offset    INTEGER,
        offset_source  TEXT CHECK (offset_source IN ('found', 'you')),
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX materials_subject ON materials (subject_id);
      CREATE TABLE material_pages (
        material_id  TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        pdf_page     INTEGER NOT NULL,
        text         TEXT NOT NULL,
        practice     BOOLEAN NOT NULL DEFAULT false,
        PRIMARY KEY (material_id, pdf_page)
      );
    `,
  },
  {
    // Phase 1a slice 2 (16 Dec): a subject's syllabus as topics, and the pages that teach each topic.
    // source: ai (from Claude) or you (set or changed by you; a new linking run never touches your links).
    // status is for topic progress (slice 5); every topic starts not started. *_usage: what the last call cost.
    id: 14,
    sql: `
      ALTER TABLE subjects ADD COLUMN syllabus_text TEXT;
      ALTER TABLE subjects ADD COLUMN syllabus_usage JSONB;
      ALTER TABLE subjects ADD COLUMN link_usage JSONB;
      CREATE TABLE syllabus_topics (
        id          TEXT PRIMARY KEY,
        subject_id  TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL,
        unit        TEXT,
        title       TEXT NOT NULL,
        source      TEXT NOT NULL CHECK (source IN ('ai', 'you')),
        status      TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'taught', 'checked', 'revised')),
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX syllabus_topics_subject ON syllabus_topics (subject_id, position);
      CREATE TABLE topic_pages (
        topic_id     TEXT NOT NULL REFERENCES syllabus_topics(id) ON DELETE CASCADE,
        material_id  TEXT NOT NULL,
        pdf_page     INTEGER NOT NULL,
        position     INTEGER NOT NULL DEFAULT 0,
        source       TEXT NOT NULL CHECK (source IN ('ai', 'you')),
        PRIMARY KEY (topic_id, material_id, pdf_page),
        FOREIGN KEY (material_id, pdf_page) REFERENCES material_pages (material_id, pdf_page) ON DELETE CASCADE
      );
    `,
  },
  {
    // Phase 1a slice 4 (16 Dec): a study chat can belong to a subject (answers come from its books) and to one
    // syllabus topic ("Teach me this topic"). Removing the subject or topic keeps the chat, no longer linked.
    id: 15,
    sql: `
      ALTER TABLE conversations ADD COLUMN subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL;
      ALTER TABLE conversations ADD COLUMN topic_id TEXT REFERENCES syllabus_topics(id) ON DELETE SET NULL;
    `,
  },
  {
    // Phase 1a slice 5 (16 Dec): right Check yourself answers in a topic's chats; enough of them mark it checked.
    id: 16,
    sql: `ALTER TABLE syllabus_topics ADD COLUMN checks_right INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Part B (19 Dec): smarter search. One vector per teaching page and model (voyage-4: 1024 numbers as 4-byte
    // floats). The model is part of the key, so a new model adds its own vectors instead of mixing with the old ones.
    // PGlite has no vector extension bundled, so similarity is worked out in TypeScript (smart-search.ts).
    id: 17,
    sql: `
      CREATE TABLE page_vectors (
        material_id  TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        pdf_page     INTEGER NOT NULL,
        model        TEXT NOT NULL,
        dims         INTEGER NOT NULL,
        vector       BYTEA NOT NULL,
        PRIMARY KEY (material_id, pdf_page, model)
      );
    `,
  },
  {
    // R5 (20 Dec): the subject map. A topic's main ideas (pulled from its pages once) and the links between them:
    // the book's own (shown only when the student asks for one they missed) and the student's, each checked.
    id: 18,
    sql: `
      CREATE TABLE map_ideas (
        id          TEXT PRIMARY KEY,
        topic_id    TEXT NOT NULL REFERENCES syllabus_topics(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL,
        name        TEXT NOT NULL,
        meaning     TEXT NOT NULL,
        material_id TEXT,
        pdf_page    INTEGER,
        page_label  TEXT
      );
      CREATE INDEX map_ideas_topic ON map_ideas (topic_id, position);
      CREATE TABLE map_links (
        id          TEXT PRIMARY KEY,
        topic_id    TEXT NOT NULL REFERENCES syllabus_topics(id) ON DELETE CASCADE,
        from_idea   TEXT NOT NULL REFERENCES map_ideas(id) ON DELETE CASCADE,
        to_idea     TEXT NOT NULL REFERENCES map_ideas(id) ON DELETE CASCADE,
        type        TEXT NOT NULL,
        made_by     TEXT NOT NULL CHECK (made_by IN ('you', 'book')),
        revealed    BOOLEAN NOT NULL DEFAULT false,
        verdict     TEXT NOT NULL,
        reason      TEXT NOT NULL DEFAULT '',
        book_words  TEXT NOT NULL DEFAULT '',
        material_id TEXT,
        pdf_page    INTEGER,
        page_label  TEXT,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX map_links_topic ON map_links (topic_id, created_at);
      CREATE TABLE map_usage (
        topic_id      TEXT PRIMARY KEY REFERENCES syllabus_topics(id) ON DELETE CASCADE,
        model         TEXT,
        input_tokens  INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        at            TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `,
  },
  {
    // R6 (20 Dec): the exam coach. When a topic was first learned (spaced revision counts from it; topics learned
    // before this are left without a date), the student's approved plan per subject, and the coach's spend per day
    // (its daily limit).
    id: 19,
    sql: `
      ALTER TABLE syllabus_topics ADD COLUMN taught_at TIMESTAMPTZ;
      CREATE TABLE study_plans (
        subject_id      TEXT PRIMARY KEY REFERENCES subjects(id) ON DELETE CASCADE,
        exam_date       TEXT NOT NULL,
        minutes_per_day INTEGER NOT NULL,
        days_off        JSONB NOT NULL,
        plan            JSONB NOT NULL,
        summary         TEXT NOT NULL,
        model           TEXT,
        approved_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE coach_usage (
        day           TEXT PRIMARY KEY,
        input_tokens  INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        usd           DOUBLE PRECISION NOT NULL DEFAULT 0
      );
    `,
  },
  {
    // R6 step 7 (20 Dec): what went to Google: a subject's plan into Calendar (its events), a topic's notes into
    // Drive (the Doc). Kept so the screen can say when, link to it, and warn before sending twice.
    id: 20,
    sql: `
      CREATE TABLE google_sent (
        kind     TEXT NOT NULL CHECK (kind IN ('plan', 'notes')),
        ref      TEXT NOT NULL,
        detail   JSONB NOT NULL,
        at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (kind, ref)
      );
    `,
  },
];

export type Db = PGlite;

/** dataDir "memory" (tests) keeps everything in memory; otherwise a folder on disk. */
export async function openDb(dataDir: string): Promise<Db> {
  let db: PGlite;
  if (dataDir === "memory") {
    db = new PGlite();
  } else {
    mkdirSync(dataDir, { recursive: true });
    db = new PGlite(dataDir);
  }
  await migrate(db);
  return db;
}

export async function migrate(db: Db): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = await db.query<{ id: number }>("SELECT id FROM schema_migrations");
  const applied = new Set(done.rows.map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue;
    await db.transaction(async (tx) => {
      await tx.exec(m.sql);
      await tx.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
    });
  }
}
