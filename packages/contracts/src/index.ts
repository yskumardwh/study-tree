import { z } from "zod";

/** Shapes shared by the web app and the API. One place, so a change shows up as a type error on both sides. */

export const ProviderName = z.enum(["fake", "claude"]);
export type ProviderName = z.infer<typeof ProviderName>;

export const HealthResponse = z.object({
  ok: z.literal(true),
  provider: ProviderName,
  model: z.string().nullable(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const Conversation = z.object({
  id: z.string(),
  title: z.string(),
  /** Picked by Claude with the short name (UI pass 2, 4a), or by you. */
  emoji: z.string().nullable(),
  /** auto: from the first question; ai: named by Claude; user: renamed by you (never changed again). */
  titleSource: z.enum(["auto", "ai", "user"]),
  pinned: z.boolean(),
  /** For the sprig drawing (8c): how many questions, and after which question each branch hangs. */
  questionCount: z.number().int(),
  branchAt: z.array(z.number().int()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Conversation = z.infer<typeof Conversation>;

/** Where a branch came from: the highlighted text in one main-chat message. */
export const Anchor = z.object({
  messageId: z.string(),
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  quote: z.string().min(1).max(2000),
});
export type Anchor = z.infer<typeof Anchor>;

export const Thread = z.object({
  id: z.string(),
  conversationId: z.string(),
  kind: z.enum(["main", "branch"]),
  parentThreadId: z.string().nullable(),
  anchor: Anchor.nullable(),
  title: z.string(),
  createdAt: z.string(),
});
export type Thread = z.infer<typeof Thread>;

export const Message = z.object({
  id: z.string(),
  threadId: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  status: z.enum(["complete", "interrupted", "failed"]),
  model: z.string().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  createdAt: z.string(),
});
export type Message = z.infer<typeof Message>;

export const ConversationList = z.object({ conversations: z.array(Conversation) });
export type ConversationList = z.infer<typeof ConversationList>;

export const CreatedConversation = z.object({ conversation: Conversation, mainThread: Thread });
export type CreatedConversation = z.infer<typeof CreatedConversation>;

export const ConversationDetail = z.object({
  conversation: Conversation,
  mainThread: Thread,
  messages: z.array(Message),
  branches: z.array(Thread),
});
export type ConversationDetail = z.infer<typeof ConversationDetail>;

/** Either a new question, or "try again" for the last question that got no answer. */
export const SendMessageBody = z.union([
  z.object({ content: z.string().trim().min(1).max(20_000) }),
  z.object({ retryMessageId: z.string().min(1) }),
]);
export type SendMessageBody = z.infer<typeof SendMessageBody>;

export const CreateBranchBody = Anchor;
export type CreateBranchBody = z.infer<typeof CreateBranchBody>;

export const ThreadResponse = z.object({ thread: Thread });
export type ThreadResponse = z.infer<typeof ThreadResponse>;

export const ThreadDetail = z.object({ thread: Thread, messages: z.array(Message) });
export type ThreadDetail = z.infer<typeof ThreadDetail>;

export const RenameThreadBody = z.object({ title: z.string().trim().min(1).max(120) });
export type RenameThreadBody = z.infer<typeof RenameThreadBody>;

/** Events on the answer stream (server-sent events), in order: user, delta*, then done or error. */
export const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), message: Message, thread: Thread }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("done"), message: Message, conversation: Conversation }),
  z.object({ type: z.literal("error"), error: z.string(), message: Message.nullable() }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;

/** Rename (you), pick an emoji, pin or unpin. */
export const RenameConversationBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  emoji: z.string().trim().min(1).max(16).optional(),
  pinned: z.boolean().optional(),
}).refine((b) => b.title !== undefined || b.emoji !== undefined || b.pinned !== undefined, "Nothing to change.");
export type RenameConversationBody = z.infer<typeof RenameConversationBody>;

export const ConversationResponse = z.object({ conversation: Conversation });
export type ConversationResponse = z.infer<typeof ConversationResponse>;

/**
 * Greetings and one-word replies ("hi", "yes", "ok thanks"): not real questions (UX review 10 Dec, items 2–3).
 * They never name a chat, and they stay out of the outline tree and the map unless a branch hangs off their answer.
 */
const SMALL_TALK = new Set([
  "hi", "hii", "hiya", "hello", "hey", "hey there", "hi there", "hello there", "yo", "good morning", "good evening",
  "yes", "yeah", "yep", "yup", "y", "no", "nope", "ok", "okay", "k", "kk", "sure", "fine", "alright", "right",
  "thanks", "thank you", "thx", "ty", "ok thanks", "okay thanks", "thanks a lot", "cool", "nice", "great", "good",
  "awesome", "got it", "i see", "makes sense", "hmm", "hm", "done", "continue", "go on", "next", "more", "test",
]);

export function isSmallTalk(text: string): boolean {
  const plain = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  return plain === "" || SMALL_TALK.has(plain);
}

/** Sent by the "Draw it" button under the latest answer (UX review item 13). */
export const DRAW_IT_QUESTION = "Draw a small diagram of your last answer.";

/** Ctrl+K search (8b). */
export const SearchHit = z.object({
  kind: z.enum(["chat", "question", "branch"]),
  conversationId: z.string(),
  conversationTitle: z.string(),
  emoji: z.string().nullable(),
  text: z.string(),
  /** question: the main-chat message; branch: the branch thread. */
  messageId: z.string().nullable(),
  threadId: z.string().nullable(),
});
export type SearchHit = z.infer<typeof SearchHit>;
export const SearchResponse = z.object({ hits: z.array(SearchHit) });
export type SearchResponse = z.infer<typeof SearchResponse>;

/** Study week (8e): when you asked something in the last 8 days. */
export const ActivityResponse = z.object({ askedAt: z.array(z.string()) });
export type ActivityResponse = z.infer<typeof ActivityResponse>;
