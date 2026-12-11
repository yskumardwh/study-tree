import { randomUUID } from "node:crypto";
import { DRAW_IT_QUESTION, isSmallTalk, type Anchor, type Conversation, type Message, type Thread } from "@study-tree/contracts";
import type { Db } from "./db.ts";

/** All database reads and writes in one place. Rows are mapped to the shared contract shapes. */

interface ConversationRow { id: string; title: string; created_at: Date; updated_at: Date }
interface ThreadRow {
  id: string; conversation_id: string; kind: "main" | "branch";
  parent_thread_id: string | null; anchor: Anchor | null; title: string; created_at: Date;
}
interface MessageRow {
  id: string; thread_id: string; role: "user" | "assistant"; content: string;
  status: "complete" | "interrupted" | "failed"; model: string | null;
  input_tokens: number | null; output_tokens: number | null; created_at: Date;
}

const toConversation = (r: ConversationRow): Conversation => ({
  id: r.id, title: r.title, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});
const toThread = (r: ThreadRow): Thread => ({
  id: r.id, conversationId: r.conversation_id, kind: r.kind, parentThreadId: r.parent_thread_id,
  anchor: r.anchor, title: r.title, createdAt: r.created_at.toISOString(),
});
const toMessage = (r: MessageRow): Message => ({
  id: r.id, threadId: r.thread_id, role: r.role, content: r.content, status: r.status, model: r.model,
  inputTokens: r.input_tokens, outputTokens: r.output_tokens, createdAt: r.created_at.toISOString(),
});

export const NEW_CHAT_TITLE = "New chat";
export const NEW_BRANCH_TITLE = "New branch";

export class Store {
  constructor(private readonly db: Db) {}

  async listConversations(): Promise<Conversation[]> {
    const res = await this.db.query<ConversationRow>(
      "SELECT * FROM conversations ORDER BY updated_at DESC, created_at DESC",
    );
    return res.rows.map(toConversation);
  }

  async createConversation(): Promise<{ conversation: Conversation; mainThread: Thread }> {
    const conversationId = randomUUID();
    const threadId = randomUUID();
    return this.db.transaction(async (tx) => {
      const c = await tx.query<ConversationRow>(
        "INSERT INTO conversations (id, title) VALUES ($1, $2) RETURNING *",
        [conversationId, NEW_CHAT_TITLE],
      );
      const t = await tx.query<ThreadRow>(
        "INSERT INTO threads (id, conversation_id, kind, title) VALUES ($1, $2, 'main', $3) RETURNING *",
        [threadId, conversationId, NEW_CHAT_TITLE],
      );
      return { conversation: toConversation(c.rows[0]!), mainThread: toThread(t.rows[0]!) };
    });
  }

  async getConversation(id: string): Promise<{ conversation: Conversation; mainThread: Thread } | null> {
    const c = await this.db.query<ConversationRow>("SELECT * FROM conversations WHERE id = $1", [id]);
    const t = await this.db.query<ThreadRow>(
      "SELECT * FROM threads WHERE conversation_id = $1 AND kind = 'main'",
      [id],
    );
    if (!c.rows[0] || !t.rows[0]) return null;
    return { conversation: toConversation(c.rows[0]), mainThread: toThread(t.rows[0]) };
  }

  async getThread(id: string): Promise<Thread | null> {
    const t = await this.db.query<ThreadRow>("SELECT * FROM threads WHERE id = $1", [id]);
    return t.rows[0] ? toThread(t.rows[0]) : null;
  }

  async getMessage(id: string): Promise<Message | null> {
    const res = await this.db.query<MessageRow>("SELECT * FROM messages WHERE id = $1", [id]);
    return res.rows[0] ? toMessage(res.rows[0]) : null;
  }

  /** A branch hangs off one message of the main thread (one level only in v0). */
  async createBranch(mainThread: Thread, anchor: Anchor): Promise<Thread> {
    const res = await this.db.query<ThreadRow>(
      `INSERT INTO threads (id, conversation_id, kind, parent_thread_id, anchor, title)
       VALUES ($1, $2, 'branch', $3, $4, $5) RETURNING *`,
      [randomUUID(), mainThread.conversationId, mainThread.id, JSON.stringify(anchor), NEW_BRANCH_TITLE],
    );
    return toThread(res.rows[0]!);
  }

  async listBranches(conversationId: string): Promise<Thread[]> {
    const res = await this.db.query<ThreadRow>(
      "SELECT * FROM threads WHERE conversation_id = $1 AND kind = 'branch' ORDER BY created_at, id",
      [conversationId],
    );
    return res.rows.map(toThread);
  }

  async renameThread(id: string, title: string): Promise<Thread | null> {
    const res = await this.db.query<ThreadRow>("UPDATE threads SET title = $2 WHERE id = $1 RETURNING *", [id, title]);
    return res.rows[0] ? toThread(res.rows[0]) : null;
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
      "SELECT * FROM messages WHERE thread_id = $1 ORDER BY created_at, id",
      [threadId],
    );
    return res.rows.map(toMessage);
  }

  async addMessage(input: {
    threadId: string; role: "user" | "assistant"; content: string;
    status: Message["status"]; model?: string | null; inputTokens?: number | null; outputTokens?: number | null;
  }): Promise<Message> {
    const res = await this.db.query<MessageRow>(
      `INSERT INTO messages (id, thread_id, role, content, status, model, input_tokens, output_tokens)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [randomUUID(), input.threadId, input.role, input.content, input.status,
        input.model ?? null, input.inputTokens ?? null, input.outputTokens ?? null],
    );
    return toMessage(res.rows[0]!);
  }

  /**
   * Touch the conversation. The first real question names it (named after you, not the AI: F3);
   * greetings and one-word replies are skipped (UX review item 2), and a name you gave it is kept.
   */
  async touchConversation(conversationId: string, mainQuestion?: string): Promise<Conversation> {
    const current = await this.db.query<ConversationRow>("SELECT * FROM conversations WHERE id = $1", [conversationId]);
    const title = current.rows[0]?.title ?? NEW_CHAT_TITLE;
    const rename = mainQuestion !== undefined && mainQuestion !== DRAW_IT_QUESTION && !isSmallTalk(mainQuestion) && needsName(title);
    const res = await this.db.query<ConversationRow>(
      "UPDATE conversations SET updated_at = now(), title = $2 WHERE id = $1 RETURNING *",
      [conversationId, rename ? titleFrom(mainQuestion) : title],
    );
    return toConversation(res.rows[0]!);
  }

  async renameConversation(id: string, title: string): Promise<Conversation | null> {
    const res = await this.db.query<ConversationRow>(
      "UPDATE conversations SET title = $2 WHERE id = $1 RETURNING *", [id, title],
    );
    return res.rows[0] ? toConversation(res.rows[0]) : null;
  }

  /** Chats named "hi" before item 2: renamed after their first real question, if they have one. Order is kept. */
  async fixSmallTalkTitles(): Promise<void> {
    const all = await this.db.query<ConversationRow>("SELECT * FROM conversations");
    for (const c of all.rows.filter((r) => r.title !== NEW_CHAT_TITLE && isSmallTalk(r.title))) {
      const qs = await this.db.query<{ content: string }>(
        `SELECT m.content FROM messages m JOIN threads t ON t.id = m.thread_id
          WHERE t.conversation_id = $1 AND t.kind = 'main' AND m.role = 'user' ORDER BY m.created_at, m.id`,
        [c.id],
      );
      const real = qs.rows.find((q) => !isSmallTalk(q.content));
      if (real) await this.db.query("UPDATE conversations SET title = $2 WHERE id = $1", [c.id, titleFrom(real.content)]);
    }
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
