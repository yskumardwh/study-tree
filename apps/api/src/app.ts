import Fastify, { type FastifyInstance } from "fastify";
import {
  RenameTopicBody,
  SuggestTopicsResponse,
  ShowVersionBody,
  type RedoHow,
  CheckQuizBody,
  CheckQuizResponse,
  QuizResponse,
  ConversationDetail,
  ConversationList,
  ActivityResponse,
  ConversationResponse,
  RenameConversationBody,
  SearchResponse,
  CreateBranchBody,
  MAX_BRANCH_DEPTH,
  CreateNoteBody,
  BringBackBody,
  BringBackDraftResponse,
  type ContextInfo,
  EditNoteBody,
  NoteResponse,
  CreatedConversation,
  TeachResponse,
  TopicCheckBody,
  TopicCheckResponse,
  CreateConversationBody,
  BackgroundBody,
  BACKGROUND_MAX,
  DEFAULT_PERSONA_ID,
  GOAL_MAX,
  PersonaBody,
  PersonaResponse,
  Profile,
  HealthResponse,
  KeyPointsResponse,
  RevisionResponse,
  RenameThreadBody,
  RunningNoteResponse,
  EditRunningNoteBody,
  SendMessageBody,
  ThreadDetail,
  type Message,
  type Anchor,
  type Thread,
  branchName,
  type SourceVersion,
  ThreadResponse,
  type StreamEvent,
} from "@study-tree/contracts";
import { buildMainContext, buildNestedBranchContext, buildSystemPrompt, FOLD_AFTER, indexLines, MAX_LOOKUPS, nestedIncluded, questionNumbers, WINDOW_TOKENS, windowOf, withBroughtBack, withEarlier } from "./context.ts";
import { AnswerRefusedError, ProviderSetupError, ShownError, deeperText, type ChatProvider, type DeeperNote } from "./provider.ts";
import { checkExact } from "./notecheck.ts";
import type { Store } from "./store.ts";
import type { Backups } from "./backup.ts";
import type { FoundPages, Library } from "./library.ts";
import { libraryRoutes } from "./library-routes.ts";
import { myAnswerRoutes } from "./my-answer-routes.ts";
import { mapRoutes } from "./map-routes.ts";
import { coachRoutes } from "./coach-routes.ts";
import { googleRoutes, type GoogleDeps } from "./google-routes.ts";
import { traced } from "./tracing.ts";
import { examRules, teachQuestion, withBook, type BookPage } from "./book.ts";
import { CHECKED_HOWS, runAnswerCheck } from "./answer-check.ts";

/** Phase 1a slice 5: a side-chat quiz counts as passed with at least this share of answers right. */
const QUIZ_PASS = 0.6;

/** Web search (13 Dec): at most this many searches per answer (proposal Q2). */
const MAX_SEARCHES = 3;

/** Answer again with a wish (13 Dec): one extra line to Claude. */
const HOW_LINES: Record<RedoHow, string> = {
  simpler: "Answer this again, more simply: shorter sentences, everyday words, one idea at a time.",
  detail: "Answer this again in more detail: go deeper, and cover the steps you skipped before.",
  example: "Answer this again around a worked example the learner can follow step by step.",
};
const withHow = (question: string, how: RedoHow | undefined) => (how ? `${question}\n\n(${HOW_LINES[how]})` : question);

export function buildApp(deps: { provider: ChatProvider; store: Store; backups?: Backups; library?: Library; google?: GoogleDeps | null }): FastifyInstance {
  const { provider, store, backups, library } = deps;
  const app = Fastify({ logger: false });

  /**
   * Long chats (13 Dec): fold messages that left a thread's window into its running note, after an answer.
   * One at a time per thread; runs in the background (you never wait for it). A failed fold is tried after the next answer.
   */
  const folding = new Map<string, Promise<void>>();
  function maybeFold(threadId: string): void {
    if (folding.has(threadId)) return;
    const run = (async () => {
      const history = await store.listMessages(threadId);
      const saved = await store.getRunningNote(threadId);
      const { toFold } = windowOf(history, saved?.coversThroughId ?? null);
      if (toFold.length < FOLD_AFTER) return;
      // Fold whole questions: stop before a question whose answer is still in the window.
      let upTo = toFold.length;
      if (toFold[upTo - 1]!.role === "user") upTo -= 1;
      const fold = toFold.slice(0, upTo);
      if (fold.length === 0) return;
      const nums = questionNumbers(history);
      const asked = fold.filter((m) => m.role === "user").map((m) => nums.get(m.id)!);
      const last = fold.at(-1)!;
      const to = Math.max(saved?.note.coversQuestions ?? 0, ...asked);
      const from = asked[0] ?? to;
      const prev = saved?.note ?? null;
      const made = await provider.foldNote({
        previous: prev ? { gist: prev.gist, points: prev.points, exact: prev.exact, open: prev.open, edited: prev.edited } : null,
        turns: fold.map((m) => ({ role: m.role, content: m.content })),
        from, to,
      });
      // The Exact check, by code: values already in the note stay (yours, or checked before); new ones must be in the chat.
      const known = new Set(prev?.exact ?? []);
      const fresh = made.exact.filter((v) => !known.has(v));
      const coveredText = history.slice(0, history.findIndex((m) => m.id === last.id) + 1).map((m) => m.content).join("\n");
      const checked = checkExact(fresh, coveredText);
      await store.saveRunningNote(threadId, {
        gist: made.gist, points: made.points, open: made.open,
        exact: [...made.exact.filter((v) => known.has(v)), ...checked.kept],
        // Shown until you edit the note: a later update does not hide an earlier warning.
        notFound: [...new Set([...(prev?.notFound ?? []), ...checked.notFound])].slice(-10),
      }, last.id, to, made);
    })().catch((err) => {
      if (!(err instanceof ShownError)) console.error("Updating the running note failed:", err);
    }).finally(() => folding.delete(threadId));
    folding.set(threadId, run);
  }
  /** Tests: wait for running notes being updated. */
  app.decorate("foldsSettled", async () => {
    while (folding.size) await Promise.all([...folding.values()]);
  });

  app.get<{ Params: { threadId: string } }>("/api/threads/:threadId/running-note", async (req, reply) => {
    if (!(await store.getThread(req.params.threadId))) return reply.code(404).send({ error: "Thread not found" });
    const saved = await store.getRunningNote(req.params.threadId);
    return RunningNoteResponse.parse({ runningNote: saved?.note ?? null, folding: folding.has(req.params.threadId) });
  });

  /** Your edit of a running note. It stays; the next update builds on it. */
  app.put<{ Params: { threadId: string } }>("/api/threads/:threadId/running-note", async (req, reply) => {
    const parsed = EditRunningNoteBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "The notes are too long, or a line is empty." });
    const note = await store.editRunningNote(req.params.threadId, parsed.data);
    if (!note) return reply.code(404).send({ error: "This chat has no notes yet." });
    return RunningNoteResponse.parse({ runningNote: note, folding: folding.has(req.params.threadId) });
  });

  /** Topics dashboard (13 Dec): rename a topic everywhere (a name in use merges the two). No Claude call. */
  app.post("/api/topics/rename", async (req, reply) => {
    const parsed = RenameTopicBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A topic is 1 to 40 characters." });
    const changed = await store.renameTopic(parsed.data.from, parsed.data.to);
    return { changed, conversations: await store.listConversations() };
  });

  /**
   * Topics dashboard (13 Dec): Claude suggests a topic for each chat that has none, one small naming call per chat.
   * Only the topic is used; the chat's name stays. Billed, so the browser asks first.
   */
  app.post("/api/topics/suggest", async () => {
    let named = 0;
    let failed = 0;
    for (const { id, ownName } of await store.chatsWithoutTopic()) {
      const first = await store.firstRealExchange(id);
      if (!first) continue;
      try {
        const name = await provider.nameChat(first.question, first.answer, await store.allTopics(), ownName ?? undefined);
        if (name.topic) {
          await store.suggestChatTopic(id, name.topic);
          named += 1;
        } else failed += 1;
      } catch (err) {
        failed += 1;
        console.error("Suggesting a topic failed.", err instanceof Error ? err.message : err);
      }
    }
    return SuggestTopicsResponse.parse({ named, failed, conversations: await store.listConversations() });
  });

  /** Backup (13 Dec): where backups go, and the last one. */
  app.get("/api/backup", async () => ({
    enabled: Boolean(backups?.dir), dir: backups?.dir ?? null, last: backups?.last() ?? null,
  }));

  /** Backup now (13 Dec): no Claude call. */
  app.post("/api/backup", async (_req, reply) => {
    if (!backups?.dir) return reply.code(409).send({ error: "Backups are off. Set BACKUP_DIR in .env to a folder to turn them on." });
    try {
      return { backup: await backups.make("now"), dir: backups.dir };
    } catch (err) {
      console.error(err);
      return reply.code(500).send({ error: `The backup could not be saved in ${backups.dir}. Check that the folder exists and the disk has space.` });
    }
  });

  /** Readable export (13 Dec): every chat as Markdown, in a folder beside the backups. */
  app.post("/api/export/markdown", async (_req, reply) => {
    if (!backups?.dir) return reply.code(409).send({ error: "Backups are off, so there is no folder to export to." });
    try {
      return await backups.exportMarkdown();
    } catch (err) {
      console.error(err);
      return reply.code(500).send({ error: `The export could not be saved in ${backups.dir}.` });
    }
  });

  app.get("/api/health", async () => {
    const body: HealthResponse = { ok: true, provider: provider.name, model: provider.model };
    return HealthResponse.parse(body);
  });

  app.get("/api/conversations", async () => {
    await store.fixSmallTalkTitles();
    await store.dropOldEmptyBranches();
    return ConversationList.parse({ conversations: await store.listConversations() });
  });

  app.post("/api/conversations", async (req, reply) => {
    const parsed = CreateConversationBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: `A goal can be up to ${GOAL_MAX} characters.` });
    if (parsed.data.personaId !== undefined && !(await store.persona(parsed.data.personaId))) {
      return reply.code(400).send({ error: "There is no persona with that id." });
    }
    const created = await store.createConversation(parsed.data);
    return reply.code(201).send(CreatedConversation.parse(created));
  });

  /** Personas (11 Dec): About you (your background), the persona you used last, and your own personas. */
  app.get("/api/profile", async () =>
    Profile.parse({ background: await store.background(), lastPersonaId: await store.lastPersonaId(), personas: await store.ownPersonas() }),
  );

  app.put("/api/profile/background", async (req, reply) => {
    const parsed = BackgroundBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: `Your background can be up to ${BACKGROUND_MAX} characters.` });
    await store.setBackground(parsed.data.background);
    return reply.code(204).send();
  });

  app.post("/api/personas", async (req, reply) => {
    const parsed = PersonaBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A persona needs a name (up to 60 characters) and who is answering." });
    return reply.code(201).send(PersonaResponse.parse({ persona: await store.addPersona(parsed.data) }));
  });

  app.patch<{ Params: { id: string } }>("/api/personas/:id", async (req, reply) => {
    const parsed = PersonaBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A persona needs a name (up to 60 characters) and who is answering." });
    const persona = await store.editPersona(req.params.id, parsed.data);
    if (!persona) return reply.code(404).send({ error: "Persona not found (built-in personas can't be changed)." });
    return PersonaResponse.parse({ persona });
  });

  app.delete<{ Params: { id: string } }>("/api/personas/:id", async (req, reply) => {
    if (!(await store.deletePersona(req.params.id))) return reply.code(404).send({ error: "Persona not found (built-in personas can't be deleted)." });
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    const found = await store.getConversation(req.params.id);
    if (!found) return reply.code(404).send({ error: "Conversation not found" });
    const messages = await store.listMessages(found.mainThread.id);
    const branches = await store.listBranches(found.conversation.id);
    const [usage, notes] = await Promise.all([store.usage(found.conversation.id), store.listNotes(found.conversation.id)]);
    const runningNote = (await store.getRunningNote(found.mainThread.id))?.note ?? null;
    return ConversationDetail.parse({ ...found, messages, branches, usage, notes, runningNote });
  });

  /** Rename (kept for good), pick an emoji, pin (UX review item 2, UI pass 2 item 8c). */
  app.patch<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    const parsed = RenameConversationBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A title must be 1 to 120 characters." });
    if (parsed.data.personaId !== undefined && !(await store.persona(parsed.data.personaId))) {
      return reply.code(400).send({ error: "There is no persona with that id." });
    }
    const conversation = await store.updateConversation(req.params.id, parsed.data);
    if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
    return ConversationResponse.parse({ conversation });
  });

  /**
   * 4a: Claude gives the chat a short name and an emoji, once, after its first real answer.
   * Asked by the browser after that answer; does nothing if the chat is already named (by Claude or by you).
   */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/name", async (req, reply) => {
    const current = await store.conversation(req.params.id);
    if (!current) return reply.code(404).send({ error: "Conversation not found" });
    // 13 Dec: a chat you named still gets a topic (your name stays, and is a hint); not if you chose "No topic".
    const topicOnly = current.titleSource !== "auto";
    if (topicOnly && (current.topic !== null || current.topicSource !== null)) return ConversationResponse.parse({ conversation: current });
    const first = await store.firstRealExchange(current.id);
    if (!first) return ConversationResponse.parse({ conversation: current });
    if (topicOnly) {
      try {
        const name = await provider.nameChat(first.question, first.answer, await store.allTopics(), current.title);
        if (name.topic) await store.suggestChatTopic(current.id, name.topic);
      } catch (err) {
        console.error("Picking a topic failed.", err instanceof Error ? err.message : err);
      }
      return ConversationResponse.parse({ conversation: await store.conversation(current.id) });
    }
    try {
      const name = await provider.nameChat(first.question, first.answer, await store.allTopics());
      const named = await store.nameByAi(current.id, name.title.slice(0, 80), name.emoji, name.topic ?? null);
      return ConversationResponse.parse({ conversation: named });
    } catch (err) {
      console.error("Naming the chat failed; keeping its name.", err instanceof Error ? err.message : err);
      return ConversationResponse.parse({ conversation: current });
    }
  });

  /** 8b: Ctrl+K search. */
  app.get<{ Querystring: { q?: string } }>("/api/search", async (req) => {
    const q = (req.query.q ?? "").trim();
    return SearchResponse.parse({ hits: q.length < 2 ? [] : await store.search(q.slice(0, 100)) });
  });

  /** 8e: study week. */
  app.get("/api/activity", async () => ActivityResponse.parse({ askedAt: await store.askedSince(8) }));

  /**
   * Versions quick wins (13 Dec): a side chat sees the version of the answer it started on, if that version still
   * exists, even when another one is shown. Its question is swapped too, when that version had its own.
   */
  async function asStarted(messages: Message[], anchor: Anchor): Promise<Message[]> {
    if (anchor.versionNo === undefined) return messages;
    const i = messages.findIndex((m) => m.id === anchor.messageId);
    const shown = messages[i];
    if (!shown || (shown.version?.n ?? 1) === anchor.versionNo) return messages;
    const v = await store.hiddenVersion(shown.id, anchor.versionNo);
    if (!v) return messages;
    const out = messages.slice();
    out[i] = { ...shown, content: v.content };
    const qi = out.slice(0, i).map((m) => m.role).lastIndexOf("user");
    if (v.question !== null && qi >= 0) out[qi] = { ...out[qi]!, content: v.question };
    return out;
  }

  /** For the side chat's "Started on version …" line: only when the version differs from the shown one. */
  async function sourceVersionOf(thread: Thread): Promise<SourceVersion | null> {
    const versionNo = thread.anchor?.versionNo;
    if (thread.kind !== "branch" || !thread.anchor || versionNo === undefined) return null;
    const m = await store.getMessage(thread.anchor.messageId);
    if (!m) return null;
    const shown = m.version?.n ?? (await store.shownVersionNo(m.id)) ?? 1;
    if (shown === versionNo) return null;
    return { messageId: m.id, threadId: m.threadId, started: versionNo, shown, exists: m.version?.ns.includes(versionNo) ?? false };
  }

  /** Highlight to ask (F2): a branch anchored to text in one message of the main chat or of a side chat (12 Dec). */
  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/branches", async (req, reply) => {
    const parsed = CreateBranchBody.safeParse(req.body);
    if (!parsed.success || parsed.data.end <= parsed.data.start) {
      return reply.code(400).send({ error: "A branch needs the highlighted text and its position." });
    }
    const parent = await store.getThread(req.params.threadId);
    if (!parent) return reply.code(404).send({ error: "Thread not found" });
    // The trail below the main chat: a side chat at depth MAX_BRANCH_DEPTH can't have side chats of its own.
    const depth = (await store.trail(parent.id)).length - 1;
    if (depth >= MAX_BRANCH_DEPTH) {
      return reply.code(400).send({ error: `Side chats go ${MAX_BRANCH_DEPTH} levels deep at most.` });
    }
    const message = await store.getMessage(parsed.data.messageId);
    if (!message || message.threadId !== parent.id) {
      return reply.code(400).send({ error: "That message is not in this chat." });
    }
    // 13 Dec: remember which version of the answer the words came from (the client can't set it).
    const thread = await store.createBranch(parent, { ...parsed.data, versionNo: message.version?.n ?? (await store.shownVersionNo(message.id)) ?? 1 });
    return reply.code(201).send(ThreadResponse.parse({ thread }));
  });

  app.get<{ Params: { threadId: string } }>("/api/threads/:threadId", async (req, reply) => {
    const thread = await store.getThread(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    return ThreadDetail.parse({
      thread, messages: await store.listMessages(thread.id), keyPoints: await store.getKeyPoints(thread.id),
      source: await sourceVersionOf(thread), runningNote: (await store.getRunningNote(thread.id))?.note ?? null,
    });
  });

  /** Branch titles are editable (F3). */
  // Fix 2: leaving a branch you never asked in removes it. A branch with messages is never removed here.
  app.delete<{ Params: { threadId: string } }>("/api/threads/:threadId", async (req, reply) => {
    const r = await store.deleteEmptyBranch(req.params.threadId);
    if (r === "missing") return reply.code(404).send({ error: "No such branch" });
    if (r === "not-empty") return reply.code(409).send({ error: "This branch has messages, so it is kept" });
    return reply.code(204).send();
  });

  app.patch<{ Params: { threadId: string } }>("/api/threads/:threadId", async (req, reply) => {
    const parsed = RenameThreadBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A title must be 1 to 120 characters, a topic up to 40." });
    const thread = await store.getThread(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    if (thread.kind !== "branch") return reply.code(400).send({ error: "Only branch titles can be edited." });
    let changed = thread;
    if (parsed.data.title !== undefined) changed = (await store.renameThread(thread.id, parsed.data.title))!;
    if (parsed.data.topic !== undefined) changed = (await store.setTopic(thread.id, parsed.data.topic))!;
    return ThreadResponse.parse({ thread: changed });
  });

  /**
   * Step 5 (F5): "What I learned". Key points from the branch's own messages (and the words you highlighted),
   * saved with the branch. Asked again, it remakes them from the branch as it is now. One billed call per click.
   */
  /**
   * Learning flows up (13 Dec): what the side chats one level inside this one taught: notes brought back into it,
   * and the "What I learned" notes of the side chats started in it. One entry per deeper side chat.
   */
  async function deeperFor(thread: Thread): Promise<DeeperNote[]> {
    const children = (await store.listBranches(thread.conversationId)).filter((b) => b.parentThreadId === thread.id);
    const byId = new Map(children.map((c) => [c.id, c]));
    const parts = new Map<string, string[]>();
    const add = (id: string, text: string) => parts.set(id, [...(parts.get(id) ?? []), text]);
    for (const n of await store.broughtInto(thread.id)) {
      if (n.branchThreadId && byId.has(n.branchThreadId)) add(n.branchThreadId, `Brought back, in the learner's words: ${n.body.trim()}`);
    }
    for (const c of children) {
      const kp = await store.getKeyPoints(c.id);
      if (!kp) continue;
      const lines = [kp.gist ? `Gist: ${kp.gist}` : "", ...kp.points.map((x) => `- ${x}`), kp.exact.length ? `Exact: ${kp.exact.join("; ")}` : ""];
      add(c.id, `Its notes:\n${lines.filter(Boolean).join("\n")}`);
    }
    return [...parts].map(([id, texts]) => ({ threadId: id, title: branchName(byId.get(id)!), text: texts.join("\n") }));
  }

  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/key-points", async (req, reply) => {
    const thread = await store.getThread(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    if (thread.kind !== "branch") return reply.code(400).send({ error: "Key points are made for branches." });
    const messages = (await store.listMessages(thread.id)).filter((m) => m.status === "complete");
    if (!messages.some((m) => m.role === "assistant")) {
      return reply.code(400).send({ error: "Ask something in this branch first: there is nothing to learn from yet." });
    }
    try {
      const quote = thread.anchor?.quote ?? "";
      const turns = messages.map((m) => ({ role: m.role, content: m.content }));
      const deeper = await deeperFor(thread);
      const made = await provider.keyPoints({ quote, turns, topics: await store.topics(), ...(deeper.length ? { deeper } : {}) });
      // Notes (13 Dec): the app checks every exact value against the side chat itself (no AI call).
      const source = [quote, ...turns.map((t) => t.content), deeperText(deeper)].join("\n");
      const exact = checkExact(made.exact, source);
      const keyPoints = await store.saveKeyPoints(thread.id, {
        gist: made.gist || null, points: made.points, exact: exact.kept, open: made.open, notFound: exact.notFound,
        from: deeper.map((d) => ({ threadId: d.threadId, title: d.title })),
      }, messages.at(-1)!.id, made);
      const withTopic = await store.suggestTopic(thread.id, made.topic);
      return KeyPointsResponse.parse({ keyPoints, thread: withTopic });
    } catch (err) {
      if (err instanceof ShownError || err instanceof ProviderSetupError || err instanceof AnswerRefusedError) {
        return reply.code(502).send({ error: err.message });
      }
      throw err;
    }
  });

  /**
   * B, Test me (11 Dec): three short questions from a branch's key points, then your replies checked.
   * One small billed call each. Nothing is saved.
   */
  async function quizInput(threadId: string) {
    const thread = await store.getThread(threadId);
    const points = thread ? await store.getKeyPoints(thread.id) : null;
    if (!thread || !points) return null;
    const turns = (await store.listMessages(thread.id)).filter((m) => m.status === "complete").map((m) => ({ role: m.role, content: m.content }));
    return { quote: thread.anchor?.quote ?? "", points: points.points, turns };
  }
  function shown(reply: { code(n: number): { send(b: unknown): unknown } }, err: unknown) {
    if (err instanceof ShownError) return reply.code(502).send({ error: err.message });
    throw err;
  }

  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/quiz", async (req, reply) => {
    const input = await quizInput(req.params.threadId);
    if (!input) return reply.code(400).send({ error: "Make key points for this branch first: the test is made from them." });
    try {
      return QuizResponse.parse({ questions: await provider.quiz(input) });
    } catch (err) {
      return shown(reply, err);
    }
  });

  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/quiz/check", async (req, reply) => {
    const body = CheckQuizBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Send up to 5 questions with your replies." });
    const input = await quizInput(req.params.threadId);
    if (!input) return reply.code(400).send({ error: "Make key points for this branch first: the test is made from them." });
    try {
      const results = await provider.checkQuiz(input, body.data.items);
      // Phase 1a slice 5: a quiz passed in a topic's chat (most answers right) marks the topic checked.
      const right = results.filter((r) => r.verdict === "right").length;
      if (results.length > 0 && right >= Math.ceil(results.length * QUIZ_PASS)) await advanceTopicOf(req.params.threadId, "checked");
      return CheckQuizResponse.parse({ results });
    } catch (err) {
      return shown(reply, err);
    }
  });

  /** Step 5 (F6): you revised this branch. */
  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/revised", async (req, reply) => {
    const thread = await store.markRevised(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    // Phase 1a slice 5: revising a side chat of a topic's chat marks the topic revised.
    await advanceTopicOf(thread.id, "revised");
    return ThreadResponse.parse({ thread });
  });

  /** Step 5 (F6): the revision page. */
  app.get("/api/revision", async () =>
    RevisionResponse.parse({ items: await store.revisionItems(), notes: await store.noteItems() }));

  /** Main page E: your note on words in a main-chat answer. */
  app.post<{ Params: { messageId: string } }>("/api/messages/:messageId/notes", async (req, reply) => {
    const parsed = CreateNoteBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A note must be 1 to 2,000 characters." });
    const message = await store.getMessage(req.params.messageId);
    const thread = message && await store.getThread(message.threadId);
    if (!message || !thread || message.role !== "assistant" || thread.kind !== "main") {
      return reply.code(404).send({ error: "Answer not found" });
    }
    const note = await store.addNote({ conversationId: thread.conversationId, messageId: message.id, ...parsed.data });
    return reply.code(201).send(NoteResponse.parse({ note }));
  });

  /** Bring back (12 Dec): a side chat's lesson, as a note under the words it started from. */
  async function sideChatToBringBack(threadId: string) {
    const thread = await store.getThread(threadId);
    if (!thread) return { error: 404 as const, message: "Side chat not found" };
    if (thread.kind !== "branch" || !thread.anchor) return { error: 400 as const, message: "Only a side chat can be brought back." };
    const messages = (await store.listMessages(thread.id)).filter((m) => m.status === "complete");
    if (!messages.some((m) => m.role === "assistant")) return { error: 400 as const, message: "Ask something in this side chat first." };
    return { thread, messages };
  }

  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/bring-back/draft", async (req, reply) => {
    const found = await sideChatToBringBack(req.params.threadId);
    if ("error" in found) return reply.code(found.error).send({ error: found.message });
    try {
      const deeper = await deeperFor(found.thread);
      const draft = await provider.bringBackDraft({
        quote: found.thread.anchor!.quote,
        turns: found.messages.map((m) => ({ role: m.role, content: m.content })),
        ...(deeper.length ? { deeper } : {}),
      });
      return BringBackDraftResponse.parse({ draft });
    } catch (err) {
      return shown(reply, err);
    }
  });

  app.put<{ Params: { threadId: string } }>("/api/threads/:threadId/bring-back", async (req, reply) => {
    const parsed = BringBackBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Write 1 to 2,000 characters." });
    const found = await sideChatToBringBack(req.params.threadId);
    if ("error" in found) return reply.code(found.error).send({ error: found.message });
    const note = await store.bringBack(found.thread, parsed.data.body);
    return NoteResponse.parse({ note });
  });

  app.patch<{ Params: { id: string } }>("/api/notes/:id", async (req, reply) => {
    const parsed = EditNoteBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A note must be 1 to 2,000 characters." });
    const note = await store.editNote(req.params.id, parsed.data.body);
    if (!note) return reply.code(404).send({ error: "Note not found" });
    return NoteResponse.parse({ note });
  });

  /** Answer again (13 Dec): show another version of an answer. */
  /** Versions quick wins (13 Dec): delete one version of an answer. Never its question; never the only version. */
  app.delete<{ Params: { id: string; n: string } }>("/api/messages/:id/versions/:n", async (req, reply) => {
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1) return reply.code(400).send({ error: "Say which version to delete." });
    const result = await store.deleteVersion(req.params.id, n);
    if (result === "only") return reply.code(409).send({ error: "An answer keeps at least one version." });
    if (!result) return reply.code(404).send({ error: "That version was not found." });
    return { message: result };
  });

  app.post<{ Params: { id: string } }>("/api/messages/:id/show", async (req, reply) => {
    const parsed = ShowVersionBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Say which version to show." });
    const message = await store.showVersion(req.params.id, parsed.data.n);
    if (!message) return reply.code(404).send({ error: "That version was not found." });
    return { message };
  });

  app.delete<{ Params: { id: string } }>("/api/notes/:id", async (req, reply) => {
    if (!(await store.deleteNote(req.params.id))) return reply.code(404).send({ error: "Note not found" });
    return reply.code(204).send();
  });

  /**
   * Send a question and stream the answer as server-sent events.
   * The question is saved first, so it survives a dropped connection; the answer is saved when it ends,
   * marked "interrupted" if the stream stopped early.
   */
  // R1a (19 Dec): one LangSmith trace per answer when tracing is on; its steps (search, Claude, the check) nest inside.
  app.post<{ Params: { threadId: string } }>("/api/threads/:threadId/messages", async (req, reply) => traced("answer", async () => {
    const parsed = SendMessageBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Message must be 1 to 20,000 characters." });
    const thread = await store.getThread(req.params.threadId);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });

    let history = await store.listMessages(thread.id);
    let question: string;
    let retried: Message | null = null;
    // Answer again (13 Dec): the answer that the new one replaces (it is kept as a version), and the wish, if any.
    let replaceId: string | null = null;
    let oldQuestion: string | null = null;
    let how: RedoHow | undefined;
    // Phase 1a slice 4: the answer being replaced, and whether this is Explain better (same pages, main model).
    let replaced: Message | null = null;
    let better = false;
    if ("redoMessageId" in parsed.data) {
      // Main page A and D: the last question asked again (changed first, for an edit); its answer is replaced.
      const redoId = parsed.data.redoMessageId;
      const at = history.findIndex((m) => m.id === redoId);
      const asked = history[at];
      const after = history.slice(at + 1);
      if (at < 0 || !asked || asked.role !== "user" || after.length > 1 || (after[0] && after[0].role !== "assistant")) {
        return reply.code(400).send({ error: "Only the last question can be asked again." });
      }
      // The old answer is kept as a version, so side chats and notes on it stay (no longer a reason to refuse).
      replaceId = after[0]?.id ?? null;
      replaced = after[0] ?? null;
      better = parsed.data.better === true;
      oldQuestion = asked.content;
      how = parsed.data.how;
      const content = parsed.data.content;
      retried = content !== undefined && content !== asked.content ? await store.editQuestion(asked.id, content) : asked;
      if (retried !== asked && thread.kind === "main") await store.retitleAfterEdit(thread.conversationId, asked.content, retried.content);
      question = retried.content;
      history = history.slice(0, at);
    } else if ("retryMessageId" in parsed.data) {
      // Try again (fix 5): only the thread's last message, and only a question with no answer after it.
      const last = history.at(-1);
      if (!last || last.id !== parsed.data.retryMessageId || last.role !== "user") {
        return reply.code(400).send({ error: "Only the last unanswered question can be tried again." });
      }
      retried = last;
      question = last.content;
      history = history.slice(0, -1);
    } else {
      question = parsed.data.content;
    }
    // Main-chat questions can name the chat (the first real one does); a branch's first question names the branch.
    const nameFrom = thread.kind === "main" ? question : undefined;
    // Personas: who answers in this chat (a branch uses its chat's), your goal, and your background if it is switched on.
    const chat = await store.conversation(thread.conversationId);
    const persona = (chat && (await store.persona(chat.personaId))) ?? (await store.persona(DEFAULT_PERSONA_ID))!;
    const isBranch = thread.kind === "branch" && thread.anchor !== null && thread.parentThreadId !== null;
    // Web search (13 Dec): the chat's switch (side chats follow it). While it is on, About you is not sent, so
    // personal details can't end up in search words.
    // Phase 1a slice 4: a chat that studies from your books answers from them, so it does not search the web.
    const webSearch = (chat?.webSearch ?? false) && !chat?.subjectId;
    const background = chat?.useBackground && !webSearch ? await store.background() : null;
    // Bring back (12 Dec): what side chats taught, brought back into this thread, goes in too.
    const brought = await store.broughtInto(thread.id);
    // Long chats (13 Dec): the recent part up to a token budget; earlier ones as the running note and an index.
    const saved = await store.getRunningNote(thread.id);
    const win = windowOf(history, saved?.coversThroughId ?? null);
    const nums = questionNumbers(history);
    const allBranches = await store.listBranches(thread.conversationId);
    const sideChatsOf = (answerId: string) =>
      allBranches.filter((b) => b.anchor?.messageId === answerId && b.parentThreadId === thread.id).map((b) => branchName(b));
    const index = indexLines(win.notSent, nums, sideChatsOf);
    const lookups: number[] = [];
    const lookup = index.length
      ? {
          questions: index.map((x) => x.n),
          max: MAX_LOOKUPS,
          open: async (n: number) => {
            lookups.push(n);
            const qAt = history.findIndex((m) => m.role === "user" && nums.get(m.id) === n);
            const q = history[qAt];
            if (!q) return `There is no question ${n}.`;
            const a = history[qAt + 1]?.role === "assistant" ? history[qAt + 1]! : null;
            const sides = a ? allBranches.filter((b) => b.anchor?.messageId === a.id && b.parentThreadId === thread.id) : [];
            const sideNotes: string[] = [];
            for (const b of sides) {
              const kp = await store.getKeyPoints(b.id);
              const lines = kp ? [kp.gist ?? "", ...kp.points.map((x) => `- ${x}`)].filter(Boolean) : ["(no notes made)"];
              sideNotes.push(`Side chat "${branchName(b)}":\n${lines.join("\n")}`);
            }
            const answerText = a ? a.content.slice(0, 12000) : "(no answer)";
            return [`Question ${n}: ${q.content}`, `Answer: ${answerText}`, ...sideNotes].join("\n\n");
          },
        }
      : undefined;
    let system = withEarlier(withBroughtBack(buildSystemPrompt({
      persona,
      background,
      goal: chat?.goal,
      branch: isBranch,
    }), brought), saved?.note ?? null, index, lookup !== undefined);
    // Phase 1a slice 4 (16 Dec): a chat linked to a subject answers from its books.
    //   The first question of a "Teach me this topic" chat: the topic's linked pages, on the main model (Sonnet).
    //   Explain better: the same pages as the answer it replaces, on the main model.
    //   Any other question: the best pages from search (with Haiku's textbook terms), on the fast model (Haiku).
    const subject = library && chat?.subjectId ? await library.subject(chat.subjectId) : null;
    let book: ContextInfo["book"] | undefined;
    // Answer check (19 Dec): the pages as sent, for checking the answer against them afterwards.
    let bookPages: BookPage[] = [];
    let weakMatch = false;
    let exam: { kind: "university" | "competitive"; numericals: boolean } | undefined;
    let teaching: string | null = null;
    if (library && subject) {
      const topic = chat?.topicId ? await library.topicInfo(chat.topicId) : null;
      const firstOfTopic = topic !== null && thread.kind === "main" && !history.some((m) => m.role === "user");
      let pages: BookPage[];
      let bookHow: NonNullable<ContextInfo["book"]>["how"];
      let terms: string[] | undefined;
      // Part B: what found the pages when they were searched for (word or smarter search).
      let found: FoundPages | undefined;
      const find = async (q: string, t: string[] = []): Promise<BookPage[]> => {
        found = await library.findPages(subject.id, q, t);
        return found.pages;
      };
      // Phase 1a slice 5: exam practice (asked for, or Answer again on exam practice): the topic's pages, or the best
      // pages for the question outside a topic, on the main model, shaped by the subject's exam.
      const examAsked = ("exam" in parsed.data && parsed.data.exam === true) || replaced?.contextInfo?.book?.how === "exam";
      if (examAsked) {
        bookHow = "exam";
        pages = topic ? await library.topicPages(topic.id) : await find(question);
        if (topic && pages.length === 0) pages = await find(topic.title);
        exam = { kind: subject.examKind, numericals: subject.numericals };
      } else if (better && replaced?.contextInfo?.book) {
        bookHow = "better";
        pages = await library.pagesOf(replaced.contextInfo.book.pages);
      } else if (firstOfTopic) {
        bookHow = "topic";
        teaching = topic.id;
        pages = await library.topicPages(topic.id);
        // A topic not linked to any page yet: the best pages for its name instead.
        if (pages.length === 0) pages = await find(topic.title);
      } else {
        bookHow = "search";
        const askTerms = async (): Promise<string[]> => {
          try {
            return (await provider.searchTerms({ subject: subject.name, question })).terms;
          } catch (err) {
            if (!(err instanceof ShownError)) throw err;
            return [];
          }
        };
        const smart = await library.smartSearch();
        if (smart.available && smart.on) {
          // 19 Dec (R1c eval): smarter search without Haiku's textbook terms scored the same (first 44, top 3 53, sent
          // 54 vs 55 of 57) and saves the 1.5 to 3.4 s the terms call took before every follow-up. Word search still
          // needs them: if smarter search falls back to words, the terms are asked for then.
          pages = await find(question);
          if (found?.search === "words") {
            terms = await askTerms();
            pages = await library.searchPages(subject.id, question, terms);
            found = { ...found, pages };
          }
        } else {
          terms = await askTerms();
          pages = await find(question, terms);
        }
      }
      const tier = bookHow === "search" && !better ? "fast" : "main";
      const weak = found?.weak === true;
      system = withBook(system, { subject: subject.name, topic: topic?.title ?? null, pages, weak });
      bookPages = pages;
      weakMatch = weak;
      if (exam) system = `${system}\n\n${examRules({ ...exam, name: subject.examName })}`;
      book = {
        subjectId: subject.id, how: bookHow, tier,
        pages: pages.map(({ label, materialId, pdfPage, printedPage, bookName }) => ({ label, materialId, pdfPage, printedPage, bookName })),
        ...(terms ? { terms } : {}),
        ...(found ? { search: found.search, ...(found.weak ? { weak: true } : {}), ...(found.fallback ? { fallback: found.fallback } : {}) } : {}),
      };
    }
    // What Claude saw (12 Dec): a short record kept with the answer.
    const contextInfo: ContextInfo = {
      personaId: persona.id, personaName: persona.name,
      aboutYou: Boolean(background?.trim()), goal: Boolean(chat?.goal?.trim()),
      messageIds: win.sent.map((m) => m.id), levels: [], broughtNoteIds: brought.map((n) => n.id),
      window: win.sent.length, budget: WINDOW_TOKENS,
      runningNote: saved ? { coversQuestions: saved.note.coversQuestions } : null,
      indexed: index.map((x) => x.n),
      lookups,
      ...(webSearch ? { search: { queries: [], sources: [] } } : {}),
      ...(book ? { book } : {}),
    };
    let context;
    if (isBranch && thread.anchor && thread.parentThreadId) {
      // Nested side chats (12 Dec): every level up the trail, each with the words highlighted in it.
      const trail = await store.trail(thread.id);
      const levels = [];
      const levelThreads: string[] = [];
      for (let i = 1; i < trail.length; i++) {
        const child = trail[i]!;
        if (!child.anchor) continue;
        levels.push({ messages: await asStarted(await store.listMessages(trail[i - 1]!.id), child.anchor), anchorMessageId: child.anchor.messageId, quote: child.anchor.quote });
        levelThreads.push(trail[i - 1]!.id);
      }
      context = buildNestedBranchContext({ levels, branchMessages: history, newQuestion: withHow(question, how), system, own: win.sent });
      const sent = nestedIncluded(levels, history);
      contextInfo.levels = levels.map((l, i) => ({ threadId: levelThreads[i]!, quote: l.quote, messageIds: sent.levels[i] ?? [] }));
    } else {
      context = buildMainContext(history, withHow(question, how), system, win.sent);
    }
    if (lookup) context = { ...context, lookup };
    if (webSearch) context = { ...context, webSearch: { max: MAX_SEARCHES } };
    if (book) context = { ...context, tier: book.tier, bookLabels: book.pages.map((p) => p.label), ...(exam ? { exam } : {}) };
    const userMessage = retried ?? await store.addMessage({
      threadId: thread.id, role: "user", content: question, status: "complete",
    });
    const namedThread = await store.nameBranchIfNew(thread, question);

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

    // Branch graph (13 Dec): the side chat's question count comes along, for its row in the sidebar.
    const counted = thread.kind === "branch" ? { ...namedThread, questionCount: await store.questionCountOf(thread.id) } : namedThread;
    send({ type: "user", message: userMessage, thread: counted });

    let text = "";
    try {
      const gen = provider.streamAnswer(context, abort.signal);
      let step = await gen.next();
      while (!step.done) {
        if (typeof step.value === "string") {
          text += step.value;
          send({ type: "delta", text: step.value });
        } else if ("lookup" in step.value) {
          send({ type: "lookup", question: step.value.lookup });
        } else {
          send({ type: "search", query: step.value.search });
          if (step.value.search && contextInfo.search) contextInfo.search.queries.push(step.value.search);
        }
        step = await gen.next();
      }
      const result = step.value;
      if (result.search && contextInfo.search) contextInfo.search = result.search;
      const status = abort.signal.aborted ? "interrupted" : "complete";
      // Answer check (19 Dec): lessons, exam practice and Explain better are checked once they finish.
      const checking = status === "complete" && book !== undefined && CHECKED_HOWS.includes(book.how) && text.trim() !== "";
      if (checking) contextInfo.answerCheck = { status: "checking", marks: [] };
      const saved = {
        content: text, status, model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, personaId: persona.id, contextInfo,
      } as const;
      const answer = replaceId
        ? await store.replaceAnswer(replaceId, oldQuestion, saved)
        : await store.addMessage({ threadId: thread.id, role: "assistant", ...saved });
      // Phase 1a slice 4: a topic counts as taught once its teaching answer has finished.
      if (teaching && library && status === "complete") await library.markTaught(teaching);
      const conversation = await store.touchConversation(thread.conversationId, nameFrom);
      send({ type: "done", message: answer, conversation });
      maybeFold(thread.id);
      // The answer is already shown; the check follows on the same stream and is saved even if the learner has left.
      if (checking) {
        const check = await runAnswerCheck(provider, text, bookPages, weakMatch);
        const checked = await store.setAnswerCheck(answer.id, check);
        if (checked) send({ type: "check", message: checked });
      }
    } catch (err) {
      // A new version that broke off is kept as a version too; one that never started leaves the old answer as it was.
      const partial = text.length > 0
        ? replaceId
          ? await store.replaceAnswer(replaceId, oldQuestion, { content: text, status: "interrupted", personaId: persona.id, contextInfo })
          : await store.addMessage({ threadId: thread.id, role: "assistant", content: text, status: "interrupted", personaId: persona.id, contextInfo })
        : null;
      await store.touchConversation(thread.conversationId, nameFrom);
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
  }, {
    inputs: () => ({ threadId: req.params.threadId, question: (req.body as { content?: unknown } | null)?.content ?? null }),
    outputs: () => ({}),
  })());

  // Phase 1a slice 1 (16 Dec): subjects and books, when the server has a library (tests that need none leave it out).
  if (library) void app.register(libraryRoutes, { library, provider });
  // R2 (19 Dec): Check my answer, in book chats.
  if (library) myAnswerRoutes(app, { store, library, provider });
  if (library) mapRoutes(app, { library, provider });
  if (library) coachRoutes(app, { library, provider, store });
  if (library) googleRoutes(app, { db: library.database, library, store, google: deps.google ?? null });

  /**
   * Phase 1a slice 5 (16 Dec): the syllabus topic a thread's chat teaches moves forward (never back).
   * Nothing happens for a chat that is not about a topic.
   */
  async function advanceTopicOf(threadId: string, status: "checked" | "revised"): Promise<void> {
    if (!library) return;
    const thread = await store.getThread(threadId);
    const chat = thread ? await store.conversation(thread.conversationId) : null;
    if (chat?.topicId) await library.advance(chat.topicId, status);
  }

  /** Phase 1a slice 5: a Check yourself answer in a topic's chat. Enough right answers mark the topic checked. */
  app.post<{ Params: { id: string } }>("/api/topics/:id/check", async (req, reply) => {
    const parsed = TopicCheckBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Say whether the answer was right." });
    const done = library ? await library.recordCheck(req.params.id, parsed.data.right) : null;
    if (!done) return reply.code(404).send({ error: "This topic is not there any more." });
    return TopicCheckResponse.parse(done);
  });

  /**
   * Phase 1a slice 4 (16 Dec): Teach me this topic. A new chat linked to the topic and its subject, titled after the
   * topic. The web then asks the first question (question below) in it, which is answered from the topic's pages.
   */
  app.post<{ Params: { id: string } }>("/api/topics/:id/teach", async (req, reply) => {
    const topic = library ? await library.topicInfo(req.params.id) : null;
    if (!topic) return reply.code(404).send({ error: "This topic is not there any more." });
    // The subject is the chat's dashboard topic, so the Topics page groups book chats by subject.
    const created = await store.createConversation({ subjectId: topic.subjectId, topicId: topic.id, title: topic.title, topic: topic.subjectName.slice(0, 40).trim() });
    return reply.code(201).send(TeachResponse.parse({ ...created, question: teachQuestion(topic.title) }));
  });

  return app;
}
