import type { FastifyInstance } from "fastify";
import { CheckAnswerBody, DEFAULT_PERSONA_ID, MyAnswerSetting, type ContextInfo, type StreamEvent } from "@study-tree/contracts";
import type { BookPage } from "./book.ts";
import { checkMyAnswer, type FoundPage } from "./check-my-answer.ts";
import type { Library } from "./library.ts";
import { ShownError, type ChatProvider } from "./provider.ts";
import type { Store } from "./store.ts";

/**
 * R2 Check my answer (19 Dec 2026): the switch, and the check itself in a book chat. The student's answer is saved as
 * their message and the check as the reply (its card), so both stay in the chat; checking again adds a new pair.
 * Proposal: C:\dev\proposals\2026-12-19-study-tree-r2-check-my-answer.md.
 */

/** A claim's pages: the topic's own pages that share its words first, then the subject's search. */
export function claimPages(topicPages: BookPage[], searched: BookPage[], claim: string, limit = 3): FoundPage[] {
  const words = [...new Set(claim.toLowerCase().match(/[a-z]{4,}/g) ?? [])];
  const score = (p: BookPage) => words.filter((w) => p.text.toLowerCase().includes(w)).length;
  const fromTopic = [...topicPages].filter((p) => score(p) >= Math.min(2, words.length)).sort((a, b) => score(b) - score(a)).slice(0, 2);
  const out: FoundPage[] = [];
  for (const p of [...fromTopic, ...searched]) {
    if (out.length >= limit) break;
    if (!out.some((o) => o.materialId === p.materialId && o.pdfPage === p.pdfPage)) {
      out.push({ label: p.label, materialId: p.materialId, pdfPage: p.pdfPage, text: p.text });
    }
  }
  return out;
}

/** The reply's text: a one-line summary, so the chat's history and exports read sensibly without the card. */
export function summaryOf(claims: { verdict: string }[], status: string): string {
  if (status === "no claims") return "I found no facts to check in this answer. Write a few sentences that state facts from your books.";
  if (status === "not covered") return "Your books don't seem to cover this answer: none of its points were found in them.";
  const count = (v: string) => claims.filter((c) => c.verdict === v).length;
  return `Checked ${claims.length} points against your books: ${count("supported")} supported, ${count("not in book")} not in your book, ${count("contradicts")} contradict your book.`;
}

export function myAnswerRoutes(app: FastifyInstance, deps: { store: Store; library: Library; provider: ChatProvider }): void {
  const { store, library, provider } = deps;

  app.get("/api/check-my-answer", async () => MyAnswerSetting.parse({ on: await library.myAnswerOn() }));
  app.put("/api/check-my-answer", async (req, reply) => {
    const parsed = MyAnswerSetting.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Say whether Check my answer is on." });
    await library.setMyAnswer(parsed.data.on);
    return MyAnswerSetting.parse({ on: await library.myAnswerOn() });
  });

  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/check-answer", async (req, reply) => {
    const parsed = CheckAnswerBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Write your answer first." });
    if (!(await library.myAnswerOn())) return reply.code(409).send({ error: "Check my answer is off. Turn it on in My books." });
    const thread = await store.getThread(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "This chat is not there any more." });
    const chat = await store.conversation(thread.conversationId);
    const subject = chat?.subjectId ? await library.subject(chat.subjectId) : null;
    if (!chat || !subject) return reply.code(400).send({ error: "Check my answer works in a chat that studies from your books." });
    const { question, answer } = parsed.data.myAnswer;
    const topicPages = chat.topicId ? await library.topicPages(chat.topicId) : [];
    const persona = (await store.persona(chat.personaId)) ?? (await store.persona(DEFAULT_PERSONA_ID))!;

    const userMessage = await store.addMessage({
      threadId: thread.id, role: "user", content: `Check my answer: ${question}\n\n${answer}`, status: "complete",
    });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (event: StreamEvent) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    send({ type: "user", message: userMessage, thread });
    try {
      const result = await checkMyAnswer(
        {
          model: provider,
          findPages: async (claim) => claimPages(topicPages, (await library.findPages(subject.id, claim)).pages, claim),
          onStep: (text) => send({ type: "step", text }),
        },
        { question, answer, exam: { kind: subject.examKind, name: subject.examName, numericals: subject.numericals } },
      );
      const contextInfo: ContextInfo = {
        personaId: persona.id, personaName: persona.name, aboutYou: false, goal: false,
        messageIds: [], levels: [], broughtNoteIds: [], window: 0,
        myAnswer: { ...result, question },
      };
      const message = await store.addMessage({
        threadId: thread.id, role: "assistant", content: summaryOf(result.claims, result.status), status: "complete",
        model: result.usage.model, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens,
        personaId: persona.id, contextInfo,
      });
      const conversation = await store.touchConversation(thread.conversationId);
      send({ type: "done", message, conversation });
    } catch (err) {
      const shown = err instanceof ShownError
        ? err.message
        : err instanceof Error && err.name === "TimeoutError"
          ? "Checking took too long. Try a shorter answer, or try again."
          : "Couldn't check your answer just now. Try again.";
      if (!(err instanceof ShownError)) console.error(err);
      send({ type: "error", error: shown, message: null });
    } finally {
      res.end();
    }
  });
}
