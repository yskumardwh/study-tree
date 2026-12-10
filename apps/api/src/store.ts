import { randomUUID } from "node:crypto";
import type { Conversation, Message, Thread } from "@study-tree/contracts";
import type { Db } from "./db.ts";

/** All database reads and writes in one place. Rows are mapped to the shared contract shapes. */

interface ConversationRow { id: string; title: string; created_at: Date; updated_at: Date }
interface ThreadRow {
  id: string; conversation_id: string; kind: "main" | "branch";
  parent_thread_id: string | null; title: string; created_at: Date;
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
  title: r.title, createdAt: r.created_at.toISOString(),
});
const toMessage = (r: MessageRow): Message => ({
  id: r.id, threadId: r.thread_id, role: r.role, content: r.content, status: r.status, model: r.model,
  inputTokens: r.input_tokens, outputTokens: r.output_tokens, createdAt: r.created_at.toISOString(),
});

export const NEW_CHAT_TITLE = "New chat";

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

  /** Touch the conversation; the first question becomes its title (named after you, not the AI: F3). */
  async touchConversation(conversationId: string, firstQuestion?: string): Promise<Conversation> {
    const res = await this.db.query<ConversationRow>(
      `UPDATE conversations
         SET updated_at = now(),
             title = CASE WHEN title = $2 AND $3::text IS NOT NULL THEN $3::text ELSE title END
       WHERE id = $1 RETURNING *`,
      [conversationId, NEW_CHAT_TITLE, firstQuestion ? titleFrom(firstQuestion) : null],
    );
    return toConversation(res.rows[0]!);
  }
}

export function titleFrom(question: string): string {
  const oneLine = question.replace(/\s+/g, " ").trim();
  return oneLine.length <= 60 ? oneLine : `${oneLine.slice(0, 57).trimEnd()}…`;
}
