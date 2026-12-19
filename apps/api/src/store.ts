import { randomUUID } from "node:crypto";
import { branchName, BUILT_IN_PERSONAS, MAX_BRANCH_DEPTH, DEFAULT_PERSONA_ID, DRAW_IT_QUESTION, type Persona, type PersonaBody, isSmallTalk, type Anchor, type KeyPoints, type RunningNote, type Note, type NoteItem, type RevisionItem, type Usage, type SearchHit, type ContextInfo, type Conversation, type Message, type Thread, type AnswerCheck } from "@study-tree/contracts";
import type { Db } from "./db.ts";

/** All database reads and writes in one place. Rows are mapped to the shared contract shapes. */

interface ConversationRow {
  id: string; title: string; emoji: string | null; title_source: "auto" | "ai" | "user"; pinned: boolean;
  question_count: number; branch_at: number[] | null; persona_id: string; goal: string | null; use_background: boolean; web_search?: boolean;
  created_at: Date; updated_at: Date;
  topic: string | null; topic_source: "ai" | "user" | null;
  subject_id?: string | null; topic_id?: string | null;
}
interface PersonaRow { id: string; name: string; emoji: string; role: string; how: string; created_at: Date }
const toPersona = (r: PersonaRow): Persona => ({
  id: r.id, name: r.name, emoji: r.emoji, role: r.role, how: r.how, builtIn: false,
  blurb: oneLine(r.how || r.role),
});
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 60 ? `${flat.slice(0, 58).trimEnd()}…` : flat;
}
/** Your own personas get this emoji when you leave it empty. */
export const OWN_PERSONA_EMOJI = "✨";
interface ThreadRow {
  id: string; conversation_id: string; kind: "main" | "branch";
  parent_thread_id: string | null; anchor: Anchor | null; title: string; title_source: "auto" | "user"; topic: string | null;
  last_revised_at: Date | null; created_at: Date;
  question_count?: number;
}
interface KeyPointsRow {
  thread_id: string; points: string[]; from_message_id: string; created_at: Date;
  gist?: string | null; exact?: string[] | null; still_open?: string[] | null; not_found?: string[] | null;
  from_threads?: { threadId: string; title: string }[] | null;
}
interface MessageRow {
  id: string; thread_id: string; role: "user" | "assistant"; content: string;
  status: "complete" | "interrupted" | "failed"; model: string | null;
  input_tokens: number | null; output_tokens: number | null; persona_id: string | null; created_at: Date;
  context_info?: ContextInfo | null;
  version_no?: number; other_versions?: number; version_ns?: number[] | null;
}

const toConversation = (r: ConversationRow): Conversation => ({
  id: r.id, title: r.title, emoji: r.emoji, titleSource: r.title_source, pinned: r.pinned,
  questionCount: r.question_count, branchAt: r.branch_at ?? [],
  personaId: r.persona_id, goal: r.goal, useBackground: r.use_background, webSearch: r.web_search ?? false,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
  topic: r.topic ?? null, topicSource: r.topic_source ?? null,
  subjectId: r.subject_id ?? null, topicId: r.topic_id ?? null,
});

/** A conversation with the counts the sidebar's sprig drawing needs (8c). */
const CONVERSATION_SELECT = `
  SELECT c.*,
    (SELECT count(*)::int FROM messages m JOIN threads t ON t.id = m.thread_id
      WHERE t.conversation_id = c.id AND t.kind = 'main' AND m.role = 'user') AS question_count,
    (SELECT json_agg(n ORDER BY n) FROM (
      SELECT (SELECT count(*)::int FROM messages q
               WHERE q.thread_id = b.parent_thread_id AND q.role = 'user' AND q.created_at <= a.created_at) AS n
        FROM threads b JOIN messages a ON a.id = b.anchor->>'messageId'
       WHERE b.conversation_id = c.id AND b.kind = 'branch' AND EXISTS (SELECT 1 FROM messages e WHERE e.thread_id = b.id)) s) AS branch_at
  FROM conversations c`;
const toThread = (r: ThreadRow): Thread => ({
  id: r.id, conversationId: r.conversation_id, kind: r.kind, parentThreadId: r.parent_thread_id,
  anchor: r.anchor, title: r.title, titleSource: r.title_source, topic: r.topic, lastRevisedAt: r.last_revised_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
  ...(r.question_count !== undefined ? { questionCount: r.question_count } : {}),
});
/** Long chats (13 Dec). */
interface RunningNoteRow {
  thread_id: string; gist: string; points: string[]; exact: string[]; still_open: string[]; not_found: string[];
  covers_through_id: string; covers_questions: number; edited: boolean; updated_at: Date;
}
const toRunningNote = (r: RunningNoteRow): RunningNote => ({
  threadId: r.thread_id, gist: r.gist, points: r.points, exact: r.exact, open: r.still_open, notFound: r.not_found,
  coversQuestions: r.covers_questions, edited: r.edited, updatedAt: r.updated_at.toISOString(),
});
export type RunningNoteParts = Pick<RunningNote, "gist" | "points" | "exact" | "open" | "notFound">;

/** Notes (13 Dec): what is saved for "What I learned". */
export type NoteParts = Pick<KeyPoints, "gist" | "points" | "exact" | "open" | "notFound" | "from">;
const toKeyPoints = (r: KeyPointsRow): KeyPoints => ({
  threadId: r.thread_id, gist: r.gist ?? null, points: r.points, exact: r.exact ?? [], open: r.still_open ?? [],
  notFound: r.not_found ?? [], from: r.from_threads ?? [], fromMessageId: r.from_message_id, createdAt: r.created_at.toISOString(),
});
interface NoteRow {
  id: string; conversation_id: string; message_id: string; start_at: number; end_at: number;
  quote: string; body: string; created_at: Date; updated_at: Date;
  kind: "note" | "brought"; branch_thread_id: string | null;
}
const toNote = (r: NoteRow): Note => ({
  id: r.id, conversationId: r.conversation_id, messageId: r.message_id, start: r.start_at, end: r.end_at,
  quote: r.quote, body: r.body, kind: r.kind, branchThreadId: r.branch_thread_id,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});
const toMessage = (r: MessageRow): Message => ({
  id: r.id, threadId: r.thread_id, role: r.role, content: r.content, status: r.status, model: r.model,
  inputTokens: r.input_tokens, outputTokens: r.output_tokens, personaId: r.persona_id ?? null,
  contextInfo: r.context_info ?? null, createdAt: r.created_at.toISOString(),
  ...(r.other_versions ? { version: {
    n: r.version_no ?? 1, of: r.other_versions + 1,
    ns: [...(r.version_ns ?? []), r.version_no ?? 1].sort((a, b) => a - b),
  } } : {}),
});
/** Messages with how many other versions each answer has (Answer again, 13 Dec). */
const MESSAGE_SELECT = `SELECT m.*, (SELECT count(*)::int FROM answer_versions v WHERE v.message_id = m.id) AS other_versions,
  (SELECT array_agg(v.n ORDER BY v.n) FROM answer_versions v WHERE v.message_id = m.id) AS version_ns FROM messages m`;

export const NEW_CHAT_TITLE = "New chat";
export const NEW_BRANCH_TITLE = "New branch";

export class Store {
  constructor(private readonly db: Db) {}

  async listConversations(): Promise<Conversation[]> {
    const res = await this.db.query<ConversationRow>(
      `${CONVERSATION_SELECT} ORDER BY c.updated_at DESC, c.created_at DESC`,
    );
    return res.rows.map(toConversation);
  }

  async conversation(id: string): Promise<Conversation | null> {
    const res = await this.db.query<ConversationRow>(`${CONVERSATION_SELECT} WHERE c.id = $1`, [id]);
    return res.rows[0] ? toConversation(res.rows[0]) : null;
  }

  /** Personas: a new chat starts with the persona you used last, unless you picked one. */
  async createConversation(
    setup: {
      personaId?: string | undefined; goal?: string | undefined; useBackground?: boolean | undefined;
      /** Phase 1a slice 4: a chat that studies from a subject's books, maybe one of its syllabus topics, titled after it. */
      subjectId?: string | undefined; topicId?: string | undefined; title?: string | undefined;
      /** The chat's dashboard topic, set as if by you (Claude leaves it alone). */
      topic?: string | undefined;
    } = {},
  ): Promise<{ conversation: Conversation; mainThread: Thread }> {
    const conversationId = randomUUID();
    const threadId = randomUUID();
    const personaId = setup.personaId ?? (await this.lastPersonaId());
    if (setup.personaId !== undefined) await this.setSetting("last_persona", setup.personaId);
    return this.db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO conversations (id, title, persona_id, goal, use_background, subject_id, topic_id, title_source, topic, topic_source) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        [conversationId, setup.title ?? NEW_CHAT_TITLE, personaId, setup.goal || null, setup.useBackground ?? true,
          setup.subjectId ?? null, setup.topicId ?? null, setup.title ? "user" : "auto", setup.topic ?? null, setup.topic ? "user" : null],
      );
      const c = await tx.query<ConversationRow>(`${CONVERSATION_SELECT} WHERE c.id = $1`, [conversationId]);
      const t = await tx.query<ThreadRow>(
        "INSERT INTO threads (id, conversation_id, kind, title) VALUES ($1, $2, 'main', $3) RETURNING *",
        [threadId, conversationId, NEW_CHAT_TITLE],
      );
      return { conversation: toConversation(c.rows[0]!), mainThread: toThread(t.rows[0]!) };
    });
  }

  async getConversation(id: string): Promise<{ conversation: Conversation; mainThread: Thread } | null> {
    const conversation = await this.conversation(id);
    const t = await this.db.query<ThreadRow>(
      "SELECT * FROM threads WHERE conversation_id = $1 AND kind = 'main'",
      [id],
    );
    if (!conversation || !t.rows[0]) return null;
    return { conversation, mainThread: toThread(t.rows[0]) };
  }

  async getThread(id: string): Promise<Thread | null> {
    const t = await this.db.query<ThreadRow>("SELECT * FROM threads WHERE id = $1", [id]);
    return t.rows[0] ? toThread(t.rows[0]) : null;
  }

  /** Nested side chats (12 Dec): the trail from the main chat down to this thread (main first, this thread last). */
  async trail(threadId: string): Promise<Thread[]> {
    const out: Thread[] = [];
    let id: string | null = threadId;
    while (id && out.length <= MAX_BRANCH_DEPTH + 1) {
      const t = await this.getThread(id);
      if (!t) break;
      out.unshift(t);
      id = t.parentThreadId;
    }
    return out;
  }

  /**
   * Answer check (19 Dec): saves an answer's check in its record (What Claude saw), so each answer version keeps its
   * own. Only while the answer still holds the check being replaced (same status "checking"), so a version swapped in
   * meanwhile is left alone. Returns the answer, or null if it changed or is gone.
   */
  async setAnswerCheck(id: string, check: AnswerCheck): Promise<Message | null> {
    const res = await this.db.query(
      `UPDATE messages SET context_info = jsonb_set(context_info, '{answerCheck}', $2::jsonb)
        WHERE id = $1 AND context_info->'answerCheck'->>'status' = 'checking'`,
      [id, JSON.stringify(check)],
    );
    return res.affectedRows ? this.getMessage(id) : null;
  }

  async getMessage(id: string): Promise<Message | null> {
    const res = await this.db.query<MessageRow>(`${MESSAGE_SELECT} WHERE m.id = $1`, [id]);
    return res.rows[0] ? toMessage(res.rows[0]) : null;
  }

  /** A branch hangs off one message of its parent: the main chat or another branch (nested side chats, 12 Dec). */
  async createBranch(parent: Thread, anchor: Anchor): Promise<Thread> {
    const res = await this.db.query<ThreadRow>(
      `INSERT INTO threads (id, conversation_id, kind, parent_thread_id, anchor, title)
       VALUES ($1, $2, 'branch', $3, $4, $5) RETURNING *`,
      [randomUUID(), parent.conversationId, parent.id, JSON.stringify(anchor), NEW_BRANCH_TITLE],
    );
    return toThread(res.rows[0]!);
  }

  /** Branch graph (13 Dec): how many questions a thread has. */
  async questionCountOf(threadId: string): Promise<number> {
    const res = await this.db.query<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE thread_id = $1 AND role = 'user'", [threadId]);
    return res.rows[0]!.n;
  }

  async listBranches(conversationId: string): Promise<Thread[]> {
    const res = await this.db.query<ThreadRow>(
      `SELECT t.*, (SELECT count(*)::int FROM messages m WHERE m.thread_id = t.id AND m.role = 'user') AS question_count
         FROM threads t WHERE t.conversation_id = $1 AND t.kind = 'branch' ORDER BY t.created_at, t.id`,
      [conversationId],
    );
    return res.rows.map(toThread);
  }

  /** Fix 2 (11 Dec): a branch you never asked in is removed (only if it has no messages). */
  async deleteEmptyBranch(id: string): Promise<"deleted" | "not-empty" | "missing"> {
    const res = await this.db.query<{ id: string }>(
      `DELETE FROM threads t WHERE t.id = $1 AND t.kind = 'branch' AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.thread_id = t.id) RETURNING t.id`, [id],
    );
    if (res.rows.length) return "deleted";
    const t = await this.getThread(id);
    return t && t.kind === "branch" ? "not-empty" : "missing";
  }

  /** Empty branches left behind (a tab closed mid-way) go after an hour. */
  async dropOldEmptyBranches(): Promise<void> {
    await this.db.query(
      `DELETE FROM threads t WHERE t.kind = 'branch' AND t.created_at < now() - interval '1 hour' AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.thread_id = t.id)`,
    );
  }

  async renameThread(id: string, title: string): Promise<Thread | null> {
    const res = await this.db.query<ThreadRow>("UPDATE threads SET title = $2, title_source = 'user' WHERE id = $1 RETURNING *", [id, title]);
    return res.rows[0] ? toThread(res.rows[0]) : null;
  }

  /** Step 5: your topic for a branch ("" clears it). */
  async setTopic(id: string, topic: string): Promise<Thread | null> {
    const res = await this.db.query<ThreadRow>(
      "UPDATE threads SET topic = NULLIF($2, '') WHERE id = $1 RETURNING *", [id, topic],
    );
    return res.rows[0] ? toThread(res.rows[0]) : null;
  }

  /** Step 5: a suggested topic fills an empty one; a topic you set is kept. */
  async suggestTopic(id: string, topic: string): Promise<Thread> {
    const res = await this.db.query<ThreadRow>(
      "UPDATE threads SET topic = COALESCE(topic, NULLIF($2, '')) WHERE id = $1 RETURNING *", [id, topic],
    );
    return toThread(res.rows[0]!);
  }

  async markRevised(id: string): Promise<Thread | null> {
    const res = await this.db.query<ThreadRow>(
      "UPDATE threads SET last_revised_at = now() WHERE id = $1 RETURNING *", [id],
    );
    return res.rows[0] ? toThread(res.rows[0]) : null;
  }

  /** All topics in use, most used first: Claude is asked to reuse one when it fits. */
  async topics(): Promise<string[]> {
    const res = await this.db.query<{ topic: string }>(
      "SELECT topic FROM threads WHERE topic IS NOT NULL GROUP BY topic ORDER BY count(*) DESC, topic LIMIT 40",
    );
    return res.rows.map((r) => r.topic);
  }

  /** Long chats (13 Dec): the running note, and the last message it covers. */
  async getRunningNote(threadId: string): Promise<{ note: RunningNote; coversThroughId: string } | null> {
    const res = await this.db.query<RunningNoteRow>("SELECT * FROM running_notes WHERE thread_id = $1", [threadId]);
    const r = res.rows[0];
    return r ? { note: toRunningNote(r), coversThroughId: r.covers_through_id } : null;
  }

  /** Claude's update: the note now covers up to coversThroughId. Tokens add up; your edits stay marked. */
  async saveRunningNote(
    threadId: string, note: RunningNoteParts, coversThroughId: string, coversQuestions: number,
    usage: { model: string | null; inputTokens: number | null; outputTokens: number | null },
  ): Promise<RunningNote> {
    const res = await this.db.query<RunningNoteRow>(
      `INSERT INTO running_notes (thread_id, gist, points, exact, still_open, not_found, covers_through_id, covers_questions, model, input_tokens, output_tokens)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (thread_id) DO UPDATE SET gist = $2, points = $3, exact = $4, still_open = $5, not_found = $6,
         covers_through_id = $7, covers_questions = $8, model = $9,
         input_tokens = coalesce(running_notes.input_tokens, 0) + coalesce($10, 0),
         output_tokens = coalesce(running_notes.output_tokens, 0) + coalesce($11, 0), updated_at = now()
       RETURNING *`,
      [threadId, note.gist, JSON.stringify(note.points), JSON.stringify(note.exact), JSON.stringify(note.open),
        JSON.stringify(note.notFound), coversThroughId, coversQuestions, usage.model, usage.inputTokens, usage.outputTokens],
    );
    return toRunningNote(res.rows[0]!);
  }

  /** Your edit. Values you type are yours: nothing is checked or removed. */
  async editRunningNote(threadId: string, note: Pick<RunningNote, "gist" | "points" | "exact" | "open">): Promise<RunningNote | null> {
    const res = await this.db.query<RunningNoteRow>(
      `UPDATE running_notes SET gist = $2, points = $3, exact = $4, still_open = $5, not_found = '[]', edited = true, updated_at = now()
       WHERE thread_id = $1 RETURNING *`,
      [threadId, note.gist, JSON.stringify(note.points), JSON.stringify(note.exact), JSON.stringify(note.open)],
    );
    return res.rows[0] ? toRunningNote(res.rows[0]) : null;
  }

  async getKeyPoints(threadId: string): Promise<KeyPoints | null> {
    const res = await this.db.query<KeyPointsRow>("SELECT * FROM key_points WHERE thread_id = $1", [threadId]);
    return res.rows[0] ? toKeyPoints(res.rows[0]) : null;
  }

  async saveKeyPoints(
    threadId: string, note: NoteParts, fromMessageId: string,
    usage: { model: string | null; inputTokens: number | null; outputTokens: number | null },
  ): Promise<KeyPoints> {
    const res = await this.db.query<KeyPointsRow>(
      `INSERT INTO key_points (thread_id, points, from_message_id, model, input_tokens, output_tokens, gist, exact, still_open, not_found, from_threads)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (thread_id) DO UPDATE SET points = $2, from_message_id = $3, model = $4,
         input_tokens = $5, output_tokens = $6, gist = $7, exact = $8, still_open = $9, not_found = $10, from_threads = $11, created_at = now()
       RETURNING *`,
      [threadId, JSON.stringify(note.points), fromMessageId, usage.model, usage.inputTokens, usage.outputTokens,
        note.gist, JSON.stringify(note.exact), JSON.stringify(note.open), JSON.stringify(note.notFound), JSON.stringify(note.from)],
    );
    return toKeyPoints(res.rows[0]!);
  }

  /** Nested side chats (12 Dec): for every side chat, the names of the side chats above it (outermost first). */
  async branchPaths(): Promise<Map<string, string[]>> {
    const res = await this.db.query<ThreadRow>("SELECT * FROM threads WHERE kind = 'branch'");
    const byId = new Map(res.rows.map((r) => [r.id, toThread(r)]));
    const out = new Map<string, string[]>();
    for (const t of byId.values()) {
      const names: string[] = [];
      let up = t.parentThreadId ? byId.get(t.parentThreadId) : undefined;
      while (up && names.length < MAX_BRANCH_DEPTH) {
        names.unshift(branchName(up));
        up = up.parentThreadId ? byId.get(up.parentThreadId) : undefined;
      }
      out.set(t.id, names);
    }
    return out;
  }

  /** Step 5 (F6): every branch, with its chat and key points. */
  async revisionItems(): Promise<RevisionItem[]> {
    const paths = await this.branchPaths();
    const res = await this.db.query<ThreadRow & {
      c_title: string; c_emoji: string | null; answers: number; first_answer: string | null;
      k_points: string[] | null; k_from: string | null; k_created: Date | null;
      k_gist: string | null; k_exact: string[] | null; k_open: string[] | null; k_not_found: string[] | null;
      k_from_threads: { threadId: string; title: string }[] | null;
    }>(
      `SELECT t.*, c.title AS c_title, c.emoji AS c_emoji,
         (SELECT count(*)::int FROM messages m WHERE m.thread_id = t.id AND m.role = 'assistant' AND m.status = 'complete') AS answers,
         (SELECT left(m.content, 1500) FROM messages m WHERE m.thread_id = t.id AND m.role = 'assistant' AND m.status = 'complete'
           ORDER BY m.created_at, m.id LIMIT 1) AS first_answer,
         k.points AS k_points, k.from_message_id AS k_from, k.created_at AS k_created,
         k.gist AS k_gist, k.exact AS k_exact, k.still_open AS k_open, k.not_found AS k_not_found, k.from_threads AS k_from_threads
       FROM threads t JOIN conversations c ON c.id = t.conversation_id
       LEFT JOIN key_points k ON k.thread_id = t.id
       WHERE t.kind = 'branch' AND EXISTS (SELECT 1 FROM messages e WHERE e.thread_id = t.id)
       ORDER BY t.created_at DESC`,
    );
    return res.rows.map((r) => ({
      thread: toThread(r),
      conversationId: r.conversation_id,
      conversationTitle: r.c_title,
      emoji: r.c_emoji,
      answers: r.answers,
      firstAnswer: r.first_answer,
      path: paths.get(r.id) ?? [],
      keyPoints: r.k_points && r.k_from && r.k_created
        ? toKeyPoints({ thread_id: r.id, points: r.k_points, from_message_id: r.k_from, created_at: r.k_created,
            gist: r.k_gist, exact: r.k_exact, still_open: r.k_open, not_found: r.k_not_found, from_threads: r.k_from_threads })
        : null,
    }));
  }

  /** Main page B: tokens saved for one chat (answers in every thread, plus key points), per model. */
  async usage(conversationId: string): Promise<Usage[]> {
    // Web search (13 Dec): searches are counted from each answer's record (What Claude saw).
    const res = await this.db.query<{ model: string | null; input_tokens: number; output_tokens: number; searches: number }>(
      `SELECT model, sum(i)::int AS input_tokens, sum(o)::int AS output_tokens, sum(s)::int AS searches FROM (
         SELECT m.model, coalesce(m.input_tokens, 0) AS i, coalesce(m.output_tokens, 0) AS o,
                coalesce(jsonb_array_length(m.context_info->'search'->'queries'), 0) AS s
           FROM messages m JOIN threads t ON t.id = m.thread_id
          WHERE t.conversation_id = $1 AND (m.input_tokens IS NOT NULL OR m.output_tokens IS NOT NULL)
         UNION ALL
         SELECT v.model, coalesce(v.input_tokens, 0), coalesce(v.output_tokens, 0),
                coalesce(jsonb_array_length(v.context_info->'search'->'queries'), 0)
           FROM answer_versions v JOIN messages m ON m.id = v.message_id JOIN threads t ON t.id = m.thread_id
          WHERE t.conversation_id = $1 AND (v.input_tokens IS NOT NULL OR v.output_tokens IS NOT NULL)
         UNION ALL
         -- Answer check (19 Dec): its Haiku tokens, kept in each answer's record (current answers and older versions).
         SELECT c->>'model', coalesce((c->>'inputTokens')::int, 0), coalesce((c->>'outputTokens')::int, 0), 0
           FROM (SELECT m.context_info->'answerCheck'->'usage' AS c FROM messages m JOIN threads t ON t.id = m.thread_id
                  WHERE t.conversation_id = $1
                 UNION ALL
                 SELECT v.context_info->'answerCheck'->'usage' FROM answer_versions v JOIN messages m ON m.id = v.message_id
                   JOIN threads t ON t.id = m.thread_id WHERE t.conversation_id = $1) cu
          WHERE c IS NOT NULL AND ((c->>'inputTokens')::int > 0 OR (c->>'outputTokens')::int > 0)
         UNION ALL
         SELECT k.model, coalesce(k.input_tokens, 0), coalesce(k.output_tokens, 0), 0
           FROM key_points k JOIN threads t ON t.id = k.thread_id
          WHERE t.conversation_id = $1 AND (k.input_tokens IS NOT NULL OR k.output_tokens IS NOT NULL)
         UNION ALL
         SELECT r.model, coalesce(r.input_tokens, 0), coalesce(r.output_tokens, 0), 0
           FROM running_notes r JOIN threads t ON t.id = r.thread_id
          WHERE t.conversation_id = $1 AND (r.input_tokens IS NOT NULL OR r.output_tokens IS NOT NULL)
       ) u GROUP BY model ORDER BY model`,
      [conversationId],
    );
    return res.rows.map((r) => ({
      model: r.model, inputTokens: r.input_tokens, outputTokens: r.output_tokens, ...(r.searches ? { searches: r.searches } : {}),
    }));
  }

  /** Main page E: notes. */
  async listNotes(conversationId: string): Promise<Note[]> {
    const res = await this.db.query<NoteRow>(
      "SELECT * FROM notes WHERE conversation_id = $1 ORDER BY created_at, id",
      [conversationId],
    );
    return res.rows.map(toNote);
  }

  async addNote(input: { conversationId: string; messageId: string; start: number; end: number; quote: string; body: string }): Promise<Note> {
    const res = await this.db.query<NoteRow>(
      `INSERT INTO notes (id, conversation_id, message_id, start_at, end_at, quote, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [randomUUID(), input.conversationId, input.messageId, input.start, input.end, input.quote, input.body],
    );
    return toNote(res.rows[0]!);
  }

  /** Bring back (12 Dec): what a side chat taught, under the words it started from. Bringing back again replaces it. */
  async bringBack(branch: Thread, body: string): Promise<Note> {
    const anchor = branch.anchor!;
    return this.db.transaction(async (tx) => {
      await tx.query("DELETE FROM notes WHERE kind = 'brought' AND branch_thread_id = $1", [branch.id]);
      const res = await tx.query<NoteRow>(
        `INSERT INTO notes (id, conversation_id, message_id, start_at, end_at, quote, body, kind, branch_thread_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'brought', $8) RETURNING *`,
        [randomUUID(), branch.conversationId, anchor.messageId, anchor.start, anchor.end, anchor.quote, body, branch.id],
      );
      return toNote(res.rows[0]!);
    });
  }

  /** Brought-back notes on a thread's answers: Claude sees them when that thread is asked in. */
  async broughtInto(threadId: string): Promise<Note[]> {
    const res = await this.db.query<NoteRow>(
      `SELECT n.* FROM notes n JOIN messages m ON m.id = n.message_id
        WHERE m.thread_id = $1 AND n.kind = 'brought' ORDER BY n.created_at, n.id`,
      [threadId],
    );
    return res.rows.map(toNote);
  }

  async editNote(id: string, body: string): Promise<Note | null> {
    const res = await this.db.query<NoteRow>(
      "UPDATE notes SET body = $2, updated_at = now() WHERE id = $1 RETURNING *",
      [id, body],
    );
    return res.rows[0] ? toNote(res.rows[0]) : null;
  }

  async deleteNote(id: string): Promise<boolean> {
    const res = await this.db.query("DELETE FROM notes WHERE id = $1", [id]);
    return (res.affectedRows ?? 0) > 0;
  }

  /** Every note, newest first, with its chat and the question it was written under (Revision page). */
  async noteItems(): Promise<NoteItem[]> {
    const res = await this.db.query<NoteRow & { c_title: string; c_emoji: string | null; question: string | null }>(
      `SELECT n.*, c.title AS c_title, c.emoji AS c_emoji,
         (SELECT q.content FROM messages q WHERE q.thread_id = a.thread_id AND q.role = 'user' AND q.created_at <= a.created_at
           ORDER BY q.created_at DESC, q.id DESC LIMIT 1) AS question
       FROM notes n JOIN conversations c ON c.id = n.conversation_id JOIN messages a ON a.id = n.message_id
       ORDER BY n.created_at DESC`,
    );
    return res.rows.map((r) => ({ ...toNote(r), conversationTitle: r.c_title, emoji: r.c_emoji, question: r.question }));
  }

  /** Main page A/D: an answer with a branch (that has messages) or a note on it is kept: redo would lose them. */
  async hasBranchesOrNotes(messageId: string): Promise<boolean> {
    const res = await this.db.query<{ yes: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM threads t WHERE t.anchor->>'messageId' = $1
                        AND EXISTS (SELECT 1 FROM messages e WHERE e.thread_id = t.id))
            OR EXISTS (SELECT 1 FROM notes WHERE message_id = $1) AS yes`,
      [messageId],
    );
    return res.rows[0]!.yes;
  }

  /** Main page A/D: removes an answer (and any empty branch opened on it) before it is asked again. */
  async deleteAnswer(messageId: string): Promise<void> {
    await this.db.query("DELETE FROM threads WHERE anchor->>'messageId' = $1", [messageId]);
    await this.db.query("DELETE FROM messages WHERE id = $1 AND role = 'assistant'", [messageId]);
  }

  /** Main page D: a chat still named after the words you changed takes the new words. */
  async retitleAfterEdit(conversationId: string, before: string, after: string): Promise<void> {
    await this.db.query(
      "UPDATE conversations SET title = $3 WHERE id = $1 AND title_source = 'auto' AND title = $2",
      [conversationId, titleFrom(before), titleFrom(after)],
    );
  }

  /** Main page D: your question, changed. */
  async editQuestion(messageId: string, content: string): Promise<Message> {
    const res = await this.db.query<MessageRow>(
      "UPDATE messages SET content = $2 WHERE id = $1 AND role = 'user' RETURNING *",
      [messageId, content],
    );
    return toMessage(res.rows[0]!);
  }

  /**
   * Answer again (13 Dec): the new answer takes the old one's place (same id, so side chats and notes stay);
   * the old one is kept as a version, with the question it answered (before an edit).
   */
  async replaceAnswer(id: string, oldQuestion: string | null, input: {
    content: string; status: Message["status"]; model?: string | null; inputTokens?: number | null; outputTokens?: number | null;
    personaId?: string | null; contextInfo?: ContextInfo | null;
  }): Promise<Message> {
    await this.db.transaction(async (tx) => {
      const top = await tx.query<{ top: number }>(
        "SELECT greatest((SELECT version_no FROM messages WHERE id = $1), coalesce((SELECT max(n) FROM answer_versions WHERE message_id = $1), 0)) AS top",
        [id],
      );
      await tx.query(
        `INSERT INTO answer_versions (message_id, n, question, content, status, model, input_tokens, output_tokens, persona_id, context_info, created_at)
         SELECT id, version_no, $2, content, status, model, input_tokens, output_tokens, persona_id, context_info, now() FROM messages WHERE id = $1`,
        [id, oldQuestion],
      );
      await tx.query(
        `UPDATE messages SET content = $2, status = $3, model = $4, input_tokens = $5, output_tokens = $6, persona_id = $7,
           context_info = $8, version_no = $9 WHERE id = $1`,
        [id, input.content, input.status, input.model ?? null, input.inputTokens ?? null, input.outputTokens ?? null,
          input.personaId ?? null, input.contextInfo ? JSON.stringify(input.contextInfo) : null, top.rows[0]!.top + 1],
      );
    });
    return (await this.getMessage(id))!;
  }

  /** Answer again (13 Dec): show another version of an answer; its question comes back with it. */
  async showVersion(id: string, n: number): Promise<Message | null> {
    const shown = await this.getMessage(id);
    if (!shown || shown.role !== "assistant") return null;
    if ((shown.version?.n ?? 1) === n) return shown;
    const ok = await this.db.transaction(async (tx) => {
      const v = await tx.query<{ question: string | null; content: string; status: string; model: string | null; input_tokens: number | null;
        output_tokens: number | null; persona_id: string | null; context_info: ContextInfo | null }>(
        "SELECT * FROM answer_versions WHERE message_id = $1 AND n = $2", [id, n],
      );
      const to = v.rows[0];
      if (!to) return false;
      const q = await tx.query<{ id: string; content: string }>(
        `SELECT q.id, q.content FROM messages q JOIN messages a ON a.id = $1
          WHERE q.thread_id = a.thread_id AND q.role = 'user' AND q.created_at < a.created_at ORDER BY q.created_at DESC LIMIT 1`,
        [id],
      );
      const question = q.rows[0];
      await tx.query(
        `INSERT INTO answer_versions (message_id, n, question, content, status, model, input_tokens, output_tokens, persona_id, context_info, created_at)
         SELECT id, version_no, $2, content, status, model, input_tokens, output_tokens, persona_id, context_info, now() FROM messages WHERE id = $1`,
        [id, question?.content ?? null],
      );
      await tx.query(
        `UPDATE messages SET content = $2, status = $3, model = $4, input_tokens = $5, output_tokens = $6, persona_id = $7,
           context_info = $8, version_no = $9 WHERE id = $1`,
        [id, to.content, to.status, to.model, to.input_tokens, to.output_tokens, to.persona_id,
          to.context_info ? JSON.stringify(to.context_info) : null, n],
      );
      await tx.query("DELETE FROM answer_versions WHERE message_id = $1 AND n = $2", [id, n]);
      if (question && to.question !== null && to.question !== question.content) {
        await tx.query("UPDATE messages SET content = $2 WHERE id = $1", [question.id, to.question]);
      }
      return true;
    });
    return ok ? this.getMessage(id) : null;
  }

  // ---- Versions quick wins (13 Dec) ----

  /** The version of an answer shown now. */
  async shownVersionNo(id: string): Promise<number | null> {
    const res = await this.db.query<{ version_no: number }>("SELECT version_no FROM messages WHERE id = $1", [id]);
    return res.rows[0]?.version_no ?? null;
  }

  /** A hidden version's words and its question. */
  async hiddenVersion(id: string, n: number): Promise<{ question: string | null; content: string } | null> {
    const res = await this.db.query<{ question: string | null; content: string }>(
      "SELECT question, content FROM answer_versions WHERE message_id = $1 AND n = $2", [id, n],
    );
    return res.rows[0] ?? null;
  }

  /**
   * Delete one version of an answer. The shown one gives way to the newest left. The only version can't be deleted.
   * Side chats made on it stay; they use the shown version from then on.
   */
  async deleteVersion(id: string, n: number): Promise<Message | "only" | null> {
    const shown = await this.getMessage(id);
    if (!shown || shown.role !== "assistant") return null;
    const ns = shown.version?.ns ?? [shown.version?.n ?? (await this.shownVersionNo(id)) ?? 1];
    if (!ns.includes(n)) return null;
    if (ns.length < 2) return "only";
    if ((shown.version?.n ?? 1) === n) {
      const next = Math.max(...ns.filter((x) => x !== n));
      if (!(await this.showVersion(id, next))) return null;
    }
    await this.db.query("DELETE FROM answer_versions WHERE message_id = $1 AND n = $2", [id, n]);
    return this.getMessage(id);
  }

  /** A branch is named after the learner's first question in it (F3), unless they renamed it already. */
  async nameBranchIfNew(thread: Thread, question: string): Promise<Thread> {
    if (thread.kind !== "branch") return thread;
    const res = await this.db.query<ThreadRow>(
      `UPDATE threads SET title = CASE WHEN title = $2 THEN $3 ELSE title END WHERE id = $1 RETURNING *`,
      [thread.id, NEW_BRANCH_TITLE, branchTitle(thread.anchor?.quote ?? null, question)],
    );
    return toThread(res.rows[0]!);
  }

  async listMessages(threadId: string): Promise<Message[]> {
    const res = await this.db.query<MessageRow>(
      `${MESSAGE_SELECT} WHERE m.thread_id = $1 ORDER BY m.created_at, m.id`,
      [threadId],
    );
    return res.rows.map(toMessage);
  }

  async addMessage(input: {
    threadId: string; role: "user" | "assistant"; content: string;
    status: Message["status"]; model?: string | null; inputTokens?: number | null; outputTokens?: number | null;
    personaId?: string | null;
    contextInfo?: ContextInfo | null;
  }): Promise<Message> {
    const res = await this.db.query<MessageRow>(
      `INSERT INTO messages (id, thread_id, role, content, status, model, input_tokens, output_tokens, persona_id, context_info)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [randomUUID(), input.threadId, input.role, input.content, input.status,
        input.model ?? null, input.inputTokens ?? null, input.outputTokens ?? null, input.personaId ?? null,
        input.contextInfo ? JSON.stringify(input.contextInfo) : null],
    );
    return toMessage(res.rows[0]!);
  }

  /**
   * Touch the conversation. Until Claude or you name it, the first real question names it (F3);
   * greetings and one-word replies are skipped (UX review item 2).
   */
  async touchConversation(conversationId: string, mainQuestion?: string): Promise<Conversation> {
    const current = await this.conversation(conversationId);
    const rename = current !== null && current.titleSource === "auto" && mainQuestion !== undefined &&
      mainQuestion !== DRAW_IT_QUESTION && !isSmallTalk(mainQuestion) && needsName(current.title);
    await this.db.query(
      "UPDATE conversations SET updated_at = now(), title = CASE WHEN $3 THEN $2 ELSE title END WHERE id = $1",
      [conversationId, rename ? titleFrom(mainQuestion!) : "", rename],
    );
    return (await this.conversation(conversationId))!;
  }

  /** Your changes: a new name (kept for good), an emoji, a pin; who answers, the goal ("" clears it), the background switch. */
  async updateConversation(id: string, change: {
    title?: string | undefined; emoji?: string | undefined; pinned?: boolean | undefined;
    personaId?: string | undefined; goal?: string | undefined; useBackground?: boolean | undefined; webSearch?: boolean | undefined;
    topic?: string | undefined;
  }): Promise<Conversation | null> {
    if (change.topic !== undefined) {
      // Topics dashboard (13 Dec): a topic you set is yours; "" is "No topic", also yours: Claude won't pick one again.
      const topic = change.topic.trim();
      await this.db.query("UPDATE conversations SET topic = NULLIF($2, ''), topic_source = 'user' WHERE id = $1", [id, topic]);
      const rest = { ...change, topic: undefined };
      if (Object.values(rest).every((v) => v === undefined)) return this.conversation(id);
    }
    const res = await this.db.query(
      `UPDATE conversations SET
         title = COALESCE($2, title),
         title_source = CASE WHEN $2::text IS NULL THEN title_source ELSE 'user' END,
         emoji = COALESCE($3, emoji),
         pinned = COALESCE($4, pinned),
         persona_id = COALESCE($5, persona_id),
         goal = CASE WHEN $6::text IS NULL THEN goal ELSE NULLIF($6::text, '') END,
         use_background = COALESCE($7, use_background),
         web_search = COALESCE($8, web_search)
       WHERE id = $1`,
      [id, change.title ?? null, change.emoji ?? null, change.pinned ?? null,
        change.personaId ?? null, change.goal ?? null, change.useBackground ?? null, change.webSearch ?? null],
    );
    if (res.affectedRows && change.personaId !== undefined) await this.setSetting("last_persona", change.personaId);
    return res.affectedRows ? this.conversation(id) : null;
  }

  // ---- Personas and About you (11 Dec) ----

  private async setting(key: string): Promise<string | null> {
    const res = await this.db.query<{ value: string }>("SELECT value FROM settings WHERE key = $1", [key]);
    return res.rows[0]?.value ?? null;
  }

  private async setSetting(key: string, value: string): Promise<void> {
    await this.db.query(
      "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [key, value],
    );
  }

  async background(): Promise<string> {
    return (await this.setting("background")) ?? "";
  }

  async setBackground(text: string): Promise<void> {
    await this.setSetting("background", text);
  }

  /** The persona you used last; the default one if it was deleted. */
  async lastPersonaId(): Promise<string> {
    const id = (await this.setting("last_persona")) ?? DEFAULT_PERSONA_ID;
    return (await this.persona(id)) ? id : DEFAULT_PERSONA_ID;
  }

  async ownPersonas(): Promise<Persona[]> {
    const res = await this.db.query<PersonaRow>("SELECT * FROM personas ORDER BY created_at, id");
    return res.rows.map(toPersona);
  }

  /** A built-in persona or one of yours; null if there is none with this id. */
  async persona(id: string): Promise<Persona | null> {
    const builtIn = BUILT_IN_PERSONAS.find((p) => p.id === id);
    if (builtIn) return builtIn;
    const res = await this.db.query<PersonaRow>("SELECT * FROM personas WHERE id = $1", [id]);
    return res.rows[0] ? toPersona(res.rows[0]) : null;
  }

  async addPersona(body: PersonaBody): Promise<Persona> {
    const res = await this.db.query<PersonaRow>(
      "INSERT INTO personas (id, name, emoji, role, how) VALUES ($1, $2, $3, $4, $5) RETURNING *",
      [`own-${randomUUID()}`, body.name, body.emoji || OWN_PERSONA_EMOJI, body.role, body.how],
    );
    return toPersona(res.rows[0]!);
  }

  async editPersona(id: string, body: PersonaBody): Promise<Persona | null> {
    const res = await this.db.query<PersonaRow>(
      "UPDATE personas SET name = $2, emoji = $3, role = $4, how = $5 WHERE id = $1 RETURNING *",
      [id, body.name, body.emoji || OWN_PERSONA_EMOJI, body.role, body.how],
    );
    return res.rows[0] ? toPersona(res.rows[0]) : null;
  }

  /** Chats that used it go back to the default persona. Their old answers keep its id (shown as a deleted persona). */
  async deletePersona(id: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const res = await tx.query("DELETE FROM personas WHERE id = $1", [id]);
      if (!res.affectedRows) return false;
      await tx.query("UPDATE conversations SET persona_id = $2 WHERE persona_id = $1", [id, DEFAULT_PERSONA_ID]);
      await tx.query("DELETE FROM settings WHERE key = $1 AND value = $2", ["last_persona", id]);
      return true;
    });
  }

  /** 4a: Claude's short name and emoji. Never replaces a name you gave. */
  async nameByAi(id: string, title: string, emoji: string, topic?: string | null): Promise<Conversation | null> {
    await this.db.query(
      "UPDATE conversations SET title = $2, emoji = $3, title_source = 'ai' WHERE id = $1 AND title_source = 'auto'",
      [id, title, emoji],
    );
    if (topic) await this.suggestChatTopic(id, topic);
    return this.conversation(id);
  }

  // ---- Topics dashboard (13 Dec) ----

  /** Claude's topic fills an empty one; a topic you set is never changed. */
  async suggestChatTopic(id: string, topic: string): Promise<void> {
    const t = topic.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!t) return;
    await this.db.query("UPDATE conversations SET topic = $2, topic_source = 'ai' WHERE id = $1 AND topic IS NULL AND topic_source IS NULL", [id, t]);
  }

  /** Every topic in use (chats and side chats), most used first: what Claude is asked to reuse. */
  async allTopics(): Promise<string[]> {
    const res = await this.db.query<{ topic: string }>(
      `SELECT topic FROM (SELECT topic FROM conversations WHERE topic IS NOT NULL
                          UNION ALL SELECT topic FROM threads WHERE topic IS NOT NULL) t
        GROUP BY topic ORDER BY count(*) DESC, topic LIMIT 60`,
    );
    return res.rows.map((r) => r.topic);
  }

  /** Rename a topic on chats and side chats; if the new name is in use, the two merge. Chats renamed this way are yours. */
  async renameTopic(from: string, to: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      const a = await tx.query("UPDATE conversations SET topic = $2, topic_source = 'user' WHERE topic = $1", [from, to]);
      const b = await tx.query("UPDATE threads SET topic = $2 WHERE topic = $1", [from, to]);
      return (a.affectedRows ?? 0) + (b.affectedRows ?? 0);
    });
  }

  /** Chats with no topic, for "Suggest topics"; not those where you chose "No topic". With your own name, as a hint. */
  async chatsWithoutTopic(): Promise<{ id: string; ownName: string | null }[]> {
    const res = await this.db.query<{ id: string; title: string; title_source: string }>(
      "SELECT id, title, title_source FROM conversations WHERE topic IS NULL AND topic_source IS NULL ORDER BY updated_at DESC",
    );
    return res.rows.map((r) => ({ id: r.id, ownName: r.title_source === "user" ? r.title : null }));
  }

  /** The first real question in the main chat and its answer: what Claude names the chat from. */
  async firstRealExchange(conversationId: string): Promise<{ question: string; answer: string } | null> {
    const res = await this.db.query<{ role: string; content: string }>(
      `SELECT m.role, m.content FROM messages m JOIN threads t ON t.id = m.thread_id
        WHERE t.conversation_id = $1 AND t.kind = 'main' ORDER BY m.created_at, m.id`,
      [conversationId],
    );
    const rows = res.rows;
    for (let i = 0; i < rows.length - 1; i++) {
      const q = rows[i]!;
      const a = rows[i + 1]!;
      if (q.role === "user" && a.role === "assistant" && !isSmallTalk(q.content) && q.content !== DRAW_IT_QUESTION) {
        return { question: q.content, answer: a.content };
      }
    }
    return null;
  }

  /** Chats named "hi" before item 2: renamed after their first real question, if they have one. Order is kept. */
  async fixSmallTalkTitles(): Promise<void> {
    const all = await this.db.query<{ id: string; title: string }>(
      "SELECT id, title FROM conversations WHERE title_source = 'auto'",
    );
    for (const c of all.rows.filter((r) => r.title !== NEW_CHAT_TITLE && isSmallTalk(r.title))) {
      const first = await this.firstRealExchange(c.id);
      const qs = first ? [first.question] : (await this.db.query<{ content: string }>(
        `SELECT m.content FROM messages m JOIN threads t ON t.id = m.thread_id
          WHERE t.conversation_id = $1 AND t.kind = 'main' AND m.role = 'user' ORDER BY m.created_at, m.id`,
        [c.id],
      )).rows.map((r) => r.content).filter((q) => !isSmallTalk(q));
      if (qs[0]) await this.db.query("UPDATE conversations SET title = $2 WHERE id = $1", [c.id, titleFrom(qs[0])]);
    }
  }

  /** 8b: chat names, main-chat questions and branch names containing the words. */
  async search(q: string): Promise<SearchHit[]> {
    const like = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
    const chats = await this.db.query<{ id: string; title: string; emoji: string | null }>(
      "SELECT id, title, emoji FROM conversations WHERE title ILIKE $1 ORDER BY updated_at DESC LIMIT 10", [like],
    );
    const questions = await this.db.query<{ id: string; content: string; cid: string; title: string; emoji: string | null }>(
      `SELECT m.id, m.content, c.id AS cid, c.title, c.emoji FROM messages m
         JOIN threads t ON t.id = m.thread_id JOIN conversations c ON c.id = t.conversation_id
        WHERE t.kind = 'main' AND m.role = 'user' AND m.content ILIKE $1
        ORDER BY m.created_at DESC LIMIT 15`, [like],
    );
    // Fix 1 (11 Dec): a branch is found by its name, its highlighted words, or a question asked in it.
    const branches = await this.db.query<{ id: string; title: string; title_source: "auto" | "user"; anchor: Anchor | null; cid: string; ctitle: string; emoji: string | null }>(
      `SELECT t.id, t.title, t.title_source, t.anchor, c.id AS cid, c.title AS ctitle, c.emoji FROM threads t
         JOIN conversations c ON c.id = t.conversation_id
        WHERE t.kind = 'branch' AND EXISTS (SELECT 1 FROM messages e WHERE e.thread_id = t.id) AND (t.title ILIKE $1 OR t.anchor->>'quote' ILIKE $1
          OR EXISTS (SELECT 1 FROM messages u WHERE u.thread_id = t.id AND u.role = 'user' AND u.content ILIKE $1))
        ORDER BY t.created_at DESC LIMIT 10`, [like],
    );
    // ... and answers, shown as a line around the words.
    const answers = await this.db.query<{ id: string; content: string; tid: string; kind: string; cid: string; title: string; emoji: string | null }>(
      `SELECT m.id, m.content, t.id AS tid, t.kind, c.id AS cid, c.title, c.emoji FROM messages m
         JOIN threads t ON t.id = m.thread_id JOIN conversations c ON c.id = t.conversation_id
        WHERE m.role = 'assistant' AND m.status = 'complete' AND m.content ILIKE $1
        ORDER BY m.created_at DESC LIMIT 10`, [like],
    );
    const paths = await this.branchPaths();
    return [
      ...chats.rows.map((r) => ({ kind: "chat" as const, conversationId: r.id, conversationTitle: r.title, emoji: r.emoji, text: r.title, messageId: null, threadId: null })),
      ...questions.rows.map((r) => ({ kind: "question" as const, conversationId: r.cid, conversationTitle: r.title, emoji: r.emoji, text: r.content, messageId: r.id, threadId: null })),
      ...branches.rows.map((r) => ({ kind: "branch" as const, conversationId: r.cid, conversationTitle: r.ctitle, emoji: r.emoji, text: branchName({ title: r.title, titleSource: r.title_source, anchor: r.anchor }), messageId: null, threadId: r.id, path: paths.get(r.id) ?? [] })),
      ...answers.rows.map((r) => ({
        kind: "answer" as const, conversationId: r.cid, conversationTitle: r.title, emoji: r.emoji, text: snippet(r.content, q),
        messageId: r.kind === "main" ? r.id : null, threadId: r.kind === "main" ? null : r.tid,
        ...(r.kind === "main" ? {} : { path: [...(paths.get(r.tid) ?? [])] }),
      })),
    ];
  }

  /** 8e: when you asked something in the last 8 days (the browser groups them by its own days). */
  async askedSince(days: number): Promise<string[]> {
    const res = await this.db.query<{ created_at: Date }>(
      `SELECT created_at FROM messages WHERE role = 'user' AND created_at > now() - ($1::int * interval '1 day')
        ORDER BY created_at DESC LIMIT 5000`, [days],
    );
    return res.rows.map((r) => r.created_at.toISOString());
  }
}

const needsName = (title: string) => title === NEW_CHAT_TITLE || isSmallTalk(title);

/**
 * A branch is named after the first question (F3). A very short question ("explain") says little on its own,
 * so it is joined to the highlighted words: "embeddings: explain" (proposal 10 Dec, fix 4).
 */
export function branchTitle(quote: string | null, question: string): string {
  const words = question.trim().split(/\s+/).length;
  if (!quote || words >= 4) return titleFrom(question);
  const q = quote.replace(/\s+/g, " ").trim();
  const shortQuote = q.length <= 32 ? q : `${q.slice(0, 31).trimEnd()}…`;
  return titleFrom(`${shortQuote}: ${question.trim()}`);
}

export function titleFrom(question: string): string {
  const oneLine = question.replace(/\s+/g, " ").trim();
  return oneLine.length <= 60 ? oneLine : `${oneLine.slice(0, 57).trimEnd()}…`;
}

/** A line of plain text around the first place the words appear. */
export function snippet(markdown: string, q: string): string {
  const text = markdown.replace(/```[\s\S]*?(```|$)/g, " ").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim();
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return text.slice(0, 110);
  const start = Math.max(0, at - 45);
  const end = Math.min(text.length, at + q.length + 65);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}
