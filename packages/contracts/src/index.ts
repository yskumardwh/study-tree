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
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Conversation = z.infer<typeof Conversation>;

export const Thread = z.object({
  id: z.string(),
  conversationId: z.string(),
  kind: z.enum(["main", "branch"]),
  parentThreadId: z.string().nullable(),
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
});
export type ConversationDetail = z.infer<typeof ConversationDetail>;

export const SendMessageBody = z.object({ content: z.string().trim().min(1).max(20_000) });
export type SendMessageBody = z.infer<typeof SendMessageBody>;

/** Events on the answer stream (server-sent events), in order: user, delta*, then done or error. */
export const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), message: Message }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("done"), message: Message, conversation: Conversation }),
  z.object({ type: z.literal("error"), error: z.string(), message: Message.nullable() }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;
