import Fastify, { type FastifyInstance } from "fastify";
import {
  ConversationDetail,
  ConversationList,
  CreatedConversation,
  HealthResponse,
  SendMessageBody,
  type StreamEvent,
} from "@study-tree/contracts";
import { buildMainContext } from "./context.ts";
import { ShownError, type ChatProvider } from "./provider.ts";
import type { Store } from "./store.ts";

export function buildApp(deps: { provider: ChatProvider; store: Store }): FastifyInstance {
  const { provider, store } = deps;
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => {
    const body: HealthResponse = { ok: true, provider: provider.name, model: provider.model };
    return HealthResponse.parse(body);
  });

  app.get("/api/conversations", async () => {
    return ConversationList.parse({ conversations: await store.listConversations() });
  });

  app.post("/api/conversations", async (_req, reply) => {
    const created = await store.createConversation();
    return reply.code(201).send(CreatedConversation.parse(created));
  });

  app.get<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    const found = await store.getConversation(req.params.id);
    if (!found) return reply.code(404).send({ error: "Conversation not found" });
    const messages = await store.listMessages(found.mainThread.id);
    return ConversationDetail.parse({ ...found, messages });
  });

  /**
   * Send a question and stream the answer as server-sent events.
   * The question is saved first, so it survives a dropped connection; the answer is saved when it ends,
   * marked "interrupted" if the stream stopped early.
   */
  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/messages", async (req, reply) => {
    const parsed = SendMessageBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Message must be 1 to 20,000 characters." });
    const thread = await store.getThread(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });

    const question = parsed.data.content;
    const history = await store.listMessages(thread.id);
    const isFirst = history.length === 0;
    const context = buildMainContext(history, question);
    const userMessage = await store.addMessage({
      threadId: thread.id, role: "user", content: question, status: "complete",
    });

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (event: StreamEvent) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });

    send({ type: "user", message: userMessage });

    let text = "";
    try {
      const gen = provider.streamAnswer(context, abort.signal);
      let step = await gen.next();
      while (!step.done) {
        text += step.value;
        send({ type: "delta", text: step.value });
        step = await gen.next();
      }
      const result = step.value;
      const status = abort.signal.aborted ? "interrupted" : "complete";
      const answer = await store.addMessage({
        threadId: thread.id, role: "assistant", content: text, status,
        model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens,
      });
      const conversation = await store.touchConversation(thread.conversationId, isFirst ? question : undefined);
      send({ type: "done", message: answer, conversation });
    } catch (err) {
      const partial = text.length > 0
        ? await store.addMessage({ threadId: thread.id, role: "assistant", content: text, status: "interrupted" })
        : null;
      await store.touchConversation(thread.conversationId, isFirst ? question : undefined);
      const shown = err instanceof ShownError
        ? err.message
        : abort.signal.aborted
          ? "Stopped."
          : "The answer could not be finished. Check the server log and try again.";
      if (!(err instanceof ShownError) && !abort.signal.aborted) console.error(err);
      send({ type: "error", error: shown, message: partial });
    } finally {
      res.end();
    }
  });

  return app;
}
