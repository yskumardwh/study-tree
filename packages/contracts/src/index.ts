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
  /** Personas (11 Dec): who answers in this chat, your goal for it, and whether your background is sent. */
  personaId: z.string(),
  goal: z.string().nullable(),
  useBackground: z.boolean(),
  /** Web search (13 Dec): Claude may search the web in this chat's answers. Off by default. */
  webSearch: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Topics dashboard (13 Dec): the chat's topic, suggested by Claude ("ai") or set by you ("user"; never changed by Claude). */
  topic: z.string().nullable(),
  /** "user" with no topic means you chose "No topic": Claude leaves it alone (13 Dec). */
  topicSource: z.enum(["ai", "user"]).nullable(),
  /** Phase 1a slice 4 (16 Dec): the subject whose books answer this chat, and the syllabus topic it teaches. */
  subjectId: z.string().nullable(),
  topicId: z.string().nullable(),
});
export type Conversation = z.infer<typeof Conversation>;

/** Topics dashboard (13 Dec): rename a topic everywhere; a name that already exists merges the two. */
export const RenameTopicBody = z.object({ from: z.string().trim().min(1).max(40), to: z.string().trim().min(1).max(40) });
export type RenameTopicBody = z.infer<typeof RenameTopicBody>;
export const RenameTopicResponse = z.object({ changed: z.number().int(), conversations: z.array(Conversation) });
export const SuggestTopicsResponse = z.object({ named: z.number().int(), failed: z.number().int(), conversations: z.array(Conversation) });
export type SuggestTopicsResponse = z.infer<typeof SuggestTopicsResponse>;

/**
 * Personas (11 Dec): who answers. A role plus "how to answer"; the app adds your background, your goal and its own rules.
 * Built-in ones live here (the web app lists them, the API builds prompts from them); your own are saved in the database.
 */
export const Persona = z.object({
  id: z.string(),
  name: z.string(),
  emoji: z.string(),
  /** One line for the picker. */
  blurb: z.string(),
  /** Who is answering: "a principal automation architect who ...". */
  role: z.string(),
  how: z.string(),
  builtIn: z.boolean(),
});
export type Persona = z.infer<typeof Persona>;

export const DEFAULT_PERSONA_ID = "teacher";

export const BUILT_IN_PERSONAS: Persona[] = [
  {
    id: DEFAULT_PERSONA_ID, name: "Friendly teacher", emoji: "📘", builtIn: true,
    blurb: "Plain words, short answers. The usual style.",
    role: "a patient teacher",
    how: "Explain in plain words and short sentences. Use a small example when it helps.",
  },
  {
    id: "exam-coach", name: "Exam coach", emoji: "🎯", builtIn: true,
    blurb: "What gets asked, common traps, a practice question after it teaches.",
    role: "an exam coach",
    how: "Focus on what exams ask about this topic and the common traps. Keep it short. Put a trap in one line where it fits, not under a separate Tips heading. End with one practice question only when the answer taught a topic. Do not add one to a study plan, a schedule, a list of topics, setup help or small talk.",
  },
  {
    id: "interviewer", name: "Interviewer", emoji: "🎤", builtIn: true,
    blurb: "Answers briefly, then asks you one question back.",
    role: "a technical interviewer",
    how: "Answer briefly, then ask the learner one question about it. When they reply, say what their answer got right and what it missed, then ask the next question.",
  },
  {
    id: "senior-engineer", name: "Senior engineer", emoji: "🛠", builtIn: true,
    blurb: "Trade-offs and what breaks at scale.",
    role: "a senior engineer with many years of real projects",
    how: "Explain the trade-offs, what breaks at scale, and what teams actually do in practice. Point out the risks a beginner would miss.",
  },
  {
    id: "new-learner", name: "Explain like I'm new", emoji: "🌱", builtIn: true,
    blurb: "No jargon. One idea at a time.",
    role: "a kind teacher for someone completely new to the topic",
    how: "Use no jargon; when a term is needed, explain it in everyday words. Use everyday comparisons. One idea at a time.",
  },
];

/** Your own persona. A role, not a real named person (the form says so). */
export const PersonaBody = z.object({
  name: z.string().trim().min(1).max(60),
  emoji: z.string().trim().max(16).optional(),
  role: z.string().trim().min(1).max(300),
  how: z.string().trim().max(600),
});
export type PersonaBody = z.infer<typeof PersonaBody>;
export const PersonaResponse = z.object({ persona: Persona });
export type PersonaResponse = z.infer<typeof PersonaResponse>;

export const BACKGROUND_MAX = 600;
export const GOAL_MAX = 200;
/** About you: your background (set once, used only when it helps), the persona you used last, your own personas. */
export const Profile = z.object({
  background: z.string(),
  lastPersonaId: z.string(),
  personas: z.array(Persona),
});
export type Profile = z.infer<typeof Profile>;
export const BackgroundBody = z.object({ background: z.string().trim().max(BACKGROUND_MAX) });
export type BackgroundBody = z.infer<typeof BackgroundBody>;

/** A new chat's setup; anything left out takes the defaults (your last persona, no goal, background on). */
export const CreateConversationBody = z.object({
  personaId: z.string().min(1).max(80).optional(),
  goal: z.string().trim().max(GOAL_MAX).optional(),
  useBackground: z.boolean().optional(),
});
export type CreateConversationBody = z.infer<typeof CreateConversationBody>;

/** Where a branch came from: the highlighted text in one main-chat message. */
export const Anchor = z.object({
  messageId: z.string(),
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  quote: z.string().min(1).max(2000),
  /** Versions quick wins (13 Dec): the answer version the words came from. Set by the server; older side chats have none. */
  versionNo: z.number().int().min(1).optional(),
});
export type Anchor = z.infer<typeof Anchor>;

export const Thread = z.object({
  id: z.string(),
  conversationId: z.string(),
  kind: z.enum(["main", "branch"]),
  parentThreadId: z.string().nullable(),
  anchor: Anchor.nullable(),
  title: z.string(),
  /** "user" once you renamed it; "auto" for a name made from your first question. */
  titleSource: z.enum(["auto", "user"]),
  /** Step 5: the topic tag (suggested with the key points, editable). */
  topic: z.string().nullable(),
  /** Step 5 (F6): when you last revised this branch. */
  lastRevisedAt: z.string().nullable(),
  createdAt: z.string(),
  /** Branch graph (13 Dec): how many questions a side chat has (only where side chats are listed for a chat). */
  questionCount: z.number().int().optional(),
});
export type Thread = z.infer<typeof Thread>;

/**
 * R2 Check my answer (19 Dec 2026): a student's answer, checked claim by claim against their books. Saved on the reply
 * message, so the card can be shown again. verdict: supported (green), not in book (grey), contradicts (red).
 */
const PageRef = z.object({ label: z.string(), materialId: z.string(), pdfPage: z.number().int() });
export const MyAnswerResult = z.object({
  version: z.string(),
  status: z.enum(["done", "not covered", "no claims"]),
  question: z.string(),
  claims: z.array(z.object({
    n: z.number().int(),
    quote: z.string(),
    claim: z.string(),
    verdict: z.enum(["supported", "not in book", "contradicts"]),
    reason: z.string(),
    page: PageRef.nullable(),
    bookWords: z.string(),
    rule: z.string().optional(),
  })),
  shape: z.array(z.string()),
  readAgain: z.array(PageRef),
  unchecked: z.number().int(),
  usage: z.object({ model: z.string().nullable(), inputTokens: z.number().int(), outputTokens: z.number().int() }),
  ms: z.number().int(),
});
export type MyAnswerResult = z.infer<typeof MyAnswerResult>;
/** R2: the answer to check, in a book chat. */
export const MAX_ANSWER_CHARS = 8000;
export const CheckAnswerBody = z.object({
  myAnswer: z.object({
    question: z.string().trim().min(1).max(500),
    answer: z.string().trim().min(20, "Write a little more: at least a sentence or two.").max(MAX_ANSWER_CHARS),
  }),
});
export type CheckAnswerBody = z.infer<typeof CheckAnswerBody>;
/** R2: the Check my answer switch (My books). */
export const MyAnswerSetting = z.object({ on: z.boolean() });
export type MyAnswerSetting = z.infer<typeof MyAnswerSetting>;

/** What Claude saw (12 Dec): a short record of what went into an answer. Ids only, not the text. */
export const ContextInfo = z.object({
  personaId: z.string(),
  personaName: z.string(),
  aboutYou: z.boolean(),
  goal: z.boolean(),
  /** This thread's earlier messages that were sent. */
  messageIds: z.array(z.string()),
  /** Side chats: each level up the trail (main first), the messages sent from it and the words highlighted there. */
  levels: z.array(z.object({ threadId: z.string(), quote: z.string(), messageIds: z.array(z.string()) })),
  /** Brought-back notes that were sent. */
  broughtNoteIds: z.array(z.string()),
  /** The window: how many of this thread's messages can be sent (before 13 Dec: a message count). */
  window: z.number().int(),
  /** Long chats (13 Dec): the recent part is kept up to this many tokens. */
  budget: z.number().int().optional(),
  /** Long chats: the running note sent with this answer, and the questions it covers (1 to n). */
  runningNote: z.object({ coversQuestions: z.number().int() }).nullable().optional(),
  /** Long chats: earlier questions listed in the index (by number). */
  indexed: z.array(z.number().int()).optional(),
  /** Long chats: the earlier questions Claude opened while answering. */
  lookups: z.array(z.number().int()).optional(),
  /** Web search (13 Dec): what Claude searched for, and the pages the answer cites. */
  search: z.object({
    queries: z.array(z.string()),
    sources: z.array(z.object({ url: z.string(), title: z.string() })),
  }).optional(),
  /**
   * Phase 1a slice 4 (16 Dec): the book pages sent with this answer, each with the label the answer cites it by.
   * how: "topic" = the topic's linked pages (Sonnet); "search" = the best pages for the question (Haiku);
   * "better" = Explain better, the same pages again on Sonnet; "exam" = exam practice (slice 5), on Sonnet.
   * tier: the fast (Haiku) or main (Sonnet) model.
   */
  book: z.object({
    subjectId: z.string(),
    how: z.enum(["topic", "search", "better", "exam"]),
    tier: z.enum(["fast", "main"]),
    pages: z.array(z.object({
      label: z.string(),
      materialId: z.string(),
      pdfPage: z.number().int(),
      printedPage: z.number().int().nullable(),
      bookName: z.string(),
    })),
    /** Claude Haiku's textbook terms used to find the pages, when it searched. */
    terms: z.array(z.string()).optional(),
    /**
     * Part B (19 Dec): when pages were searched for, what found them: word search, or smarter search (words + meaning
     * + reranker). weak: smarter search found only weak matches. fallback: why smarter search fell back to words.
     */
    search: z.enum(["words", "smart"]).optional(),
    weak: z.boolean().optional(),
    fallback: z.string().optional(),
  }).optional(),
  /**
   * Answer check (19 Dec): on lessons, exam practice and Explain better, the sentences a page doesn't support.
   * "checking" while it runs after the answer; "failed" shows nothing. marks: what the student sees; usage: its cost.
   */
  answerCheck: z.object({
    status: z.enum(["checking", "done", "failed"]),
    marks: z.array(z.object({ sentence: z.string(), why: z.string(), by: z.enum(["rules", "check"]) })),
    /** Every verdict, "partly" included, kept for study; not shown. */
    verdicts: z.array(z.object({ n: z.number().int(), verdict: z.enum(["yes", "partly", "no"]), reason: z.string() })).optional(),
    usage: z.object({ model: z.string().nullable(), inputTokens: z.number().int(), outputTokens: z.number().int() }).optional(),
  }).optional(),
  /** R2 (19 Dec): on the reply to Check my answer, the check itself. */
  myAnswer: MyAnswerResult.optional(),
});
export type ContextInfo = z.infer<typeof ContextInfo>;
export type AnswerCheck = NonNullable<ContextInfo["answerCheck"]>;
export type BookPageRef = NonNullable<ContextInfo["book"]>["pages"][number];

export const Message = z.object({
  id: z.string(),
  threadId: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  status: z.enum(["complete", "interrupted", "failed"]),
  model: z.string().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  /** Personas: who gave this answer (null for questions, and for answers from before personas). */
  personaId: z.string().nullable(),
  /** What Claude saw: null for questions and for answers from before 12 Dec. */
  contextInfo: ContextInfo.nullable(),
  createdAt: z.string(),
  /** Answer again (13 Dec): which version this is, when an answer has more than one. */
  version: z.object({
    n: z.number().int().min(1),
    of: z.number().int().min(2),
    /** 13 Dec: every version number, in order; numbers don't shift when one is deleted. */
    ns: z.array(z.number().int().min(1)),
  }).optional(),
});
export type Message = z.infer<typeof Message>;

/** Backup (13 Dec): where backups go and when the last one was made. */
export const BackupFile = z.object({ file: z.string(), at: z.string() });
export const BackupStatus = z.object({ enabled: z.boolean(), dir: z.string().nullable(), last: BackupFile.nullable() });
export type BackupStatus = z.infer<typeof BackupStatus>;
export const BackupMade = z.object({ backup: BackupFile, dir: z.string() });
export type BackupMade = z.infer<typeof BackupMade>;
export const MarkdownExport = z.object({ folder: z.string(), chats: z.number().int() });
export type MarkdownExport = z.infer<typeof MarkdownExport>;

/** Answer again (13 Dec): ask the same question again, plain or with one extra wish. */
export const REDO_HOW = ["simpler", "detail", "example"] as const;
export type RedoHow = (typeof REDO_HOW)[number];
export const ShowVersionBody = z.object({ n: z.number().int().min(1) });
export type ShowVersionBody = z.infer<typeof ShowVersionBody>;
export const MessageResponse = z.object({ message: Message });
export type MessageResponse = z.infer<typeof MessageResponse>;

export const ConversationList = z.object({ conversations: z.array(Conversation) });
export type ConversationList = z.infer<typeof ConversationList>;

export const CreatedConversation = z.object({ conversation: Conversation, mainThread: Thread });
export type CreatedConversation = z.infer<typeof CreatedConversation>;

/** Main page E (11 Dec): your own note on words in a main-chat answer. */
export const Note = z.object({
  id: z.string(),
  conversationId: z.string(),
  messageId: z.string(),
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  quote: z.string(),
  body: z.string(),
  /** Bring back (12 Dec): "brought" is what a side chat taught, written under the answer it started from. */
  kind: z.enum(["note", "brought"]),
  /** For a brought-back note: the side chat it came from (null once that side chat is deleted). */
  branchThreadId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Note = z.infer<typeof Note>;
export const BringBackBody = z.object({ body: z.string().trim().min(1).max(2000) });
export type BringBackBody = z.infer<typeof BringBackBody>;
export const BringBackDraftResponse = z.object({ draft: z.string() });
export type BringBackDraftResponse = z.infer<typeof BringBackDraftResponse>;
export const CreateNoteBody = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  quote: z.string().min(1).max(2000),
  body: z.string().trim().min(1).max(2000),
});
export type CreateNoteBody = z.infer<typeof CreateNoteBody>;
export const EditNoteBody = z.object({ body: z.string().trim().min(1).max(2000) });
export type EditNoteBody = z.infer<typeof EditNoteBody>;
export const NoteResponse = z.object({ note: Note });
export type NoteResponse = z.infer<typeof NoteResponse>;

/** Main page B (11 Dec): tokens saved for this chat (answers in every thread, and key points), per model. */
export const Usage = z.object({
  model: z.string().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  /** Web search (13 Dec): searches made, billed apart from tokens. */
  searches: z.number().int().optional(),
});
export type Usage = z.infer<typeof Usage>;

/**
 * Long chats (13 Dec): a chat's or side chat's running note. When older messages leave the window, Claude folds
 * them into it; it is sent with every answer. You can edit it.
 */
export const RunningNote = z.object({
  threadId: z.string(),
  gist: z.string(),
  points: z.array(z.string()),
  /** Word for word; each value Claude added was found in the messages it covers. */
  exact: z.array(z.string()),
  open: z.array(z.string()),
  /** Exact values Claude gave that the app could not find in the chat; left out. */
  notFound: z.array(z.string()),
  /** It covers questions 1 to this number. */
  coversQuestions: z.number().int(),
  /** You edited it. */
  edited: z.boolean(),
  updatedAt: z.string(),
});
export type RunningNote = z.infer<typeof RunningNote>;
export const RunningNoteResponse = z.object({ runningNote: RunningNote.nullable(), folding: z.boolean() });
export type RunningNoteResponse = z.infer<typeof RunningNoteResponse>;
export const EditRunningNoteBody = z.object({
  gist: z.string().trim().max(600),
  points: z.array(z.string().trim().min(1).max(400)).max(20),
  exact: z.array(z.string().trim().min(1).max(200)).max(20),
  open: z.array(z.string().trim().min(1).max(400)).max(10),
});
export type EditRunningNoteBody = z.infer<typeof EditRunningNoteBody>;

export const ConversationDetail = z.object({
  conversation: Conversation,
  mainThread: Thread,
  messages: z.array(Message),
  branches: z.array(Thread),
  usage: z.array(Usage),
  notes: z.array(Note),
  /** Long chats (13 Dec): the main chat's running note. */
  runningNote: RunningNote.nullable().optional(),
});
export type ConversationDetail = z.infer<typeof ConversationDetail>;

/**
 * A new question; "try again" for the last question that got no answer; or (main page A and D, 11 Dec) "redo":
 * the last question asked again, its answer replaced. With content, the question is changed first (edit).
 * Redo comes first: a plain object would match the others and drop redoMessageId.
 */
export const SendMessageBody = z.union([
  z.object({
    redoMessageId: z.string().min(1),
    content: z.string().trim().min(1).max(20_000).optional(),
    how: z.enum(["simpler", "detail", "example"]).optional(),
    /** Phase 1a slice 4 (16 Dec): Explain better: the same book pages, answered by the main model (Sonnet). */
    better: z.boolean().optional(),
  }),
  z.object({
    content: z.string().trim().min(1).max(20_000),
    /** Phase 1a slice 5 (16 Dec): exam practice in a book chat, shaped by the subject's exam type, on Sonnet. */
    exam: z.boolean().optional(),
  }),
  z.object({ retryMessageId: z.string().min(1) }),
]);
export type SendMessageBody = z.infer<typeof SendMessageBody>;

export const CreateBranchBody = Anchor;
/** Nested side chats (12 Dec): side chats inside side chats, up to this many levels below the main chat. */
export const MAX_BRANCH_DEPTH = 5;
export type CreateBranchBody = z.infer<typeof CreateBranchBody>;

export const ThreadResponse = z.object({ thread: Thread });
export type ThreadResponse = z.infer<typeof ThreadResponse>;

/** Step 5 (F5): what you learned in a branch. */
export const KeyPoints = z.object({
  threadId: z.string(),
  /** Notes (13 Dec): one line on what the side chat was about. null on key points made before notes. */
  gist: z.string().nullable(),
  points: z.array(z.string()),
  /** Names, numbers and terms, word for word; each one was found in the side chat by the app's own check. */
  exact: z.array(z.string()),
  /** Questions the side chat raised but didn't answer. */
  open: z.array(z.string()),
  /** Exact values Claude gave that the app could not find in the side chat; left out of the note. */
  notFound: z.array(z.string()),
  /** Deeper side chats whose learning went into this note (learning flows up). */
  from: z.array(z.object({ threadId: z.string(), title: z.string() })),
  /** The branch's last message when these were made; a newer message means they can be made again. */
  fromMessageId: z.string(),
  createdAt: z.string(),
});
export type KeyPoints = z.infer<typeof KeyPoints>;

/** Versions quick wins (13 Dec): a side chat started on another version of its answer than the one shown now. */
export const SourceVersion = z.object({
  messageId: z.string(),
  threadId: z.string(),
  started: z.number().int(),
  shown: z.number().int(),
  /** false: the version it started on was deleted. */
  exists: z.boolean(),
});
export type SourceVersion = z.infer<typeof SourceVersion>;
export const ThreadDetail = z.object({ thread: Thread, messages: z.array(Message), keyPoints: KeyPoints.nullable(), source: SourceVersion.nullable().optional(), runningNote: RunningNote.nullable().optional() });
export type ThreadDetail = z.infer<typeof ThreadDetail>;

/** Rename a branch, or set its topic ("" clears it). */
export const RenameThreadBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  topic: z.string().trim().max(40).optional(),
}).refine((b) => b.title !== undefined || b.topic !== undefined, "Nothing to change.");
export type RenameThreadBody = z.infer<typeof RenameThreadBody>;

/** Events on the answer stream (server-sent events), in order: user, delta*, then done or error. */
export const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), message: Message, thread: Thread }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  /** Long chats (13 Dec): Claude opens an earlier question while answering. */
  z.object({ type: z.literal("lookup"), question: z.number().int() }),
  /** Web search (13 Dec): Claude searches the web ("" while the words are still coming). */
  z.object({ type: z.literal("search"), query: z.string() }),
  z.object({ type: z.literal("done"), message: Message, conversation: Conversation }),
  /** Answer check (19 Dec): after "done" when the answer's check was "checking"; the answer with its check. Always last. */
  z.object({ type: z.literal("check"), message: Message }),
  /** R2 (19 Dec): Check my answer's progress ("Finding your points in the book… 3 of 9"). */
  z.object({ type: z.literal("step"), text: z.string() }),
  z.object({ type: z.literal("error"), error: z.string(), message: Message.nullable() }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;

/** Rename (you), pick an emoji, pin or unpin; personas: change who answers, the goal ("" clears it), the background switch. */
export const RenameConversationBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  emoji: z.string().trim().min(1).max(16).optional(),
  pinned: z.boolean().optional(),
  personaId: z.string().min(1).max(80).optional(),
  goal: z.string().trim().max(GOAL_MAX).optional(),
  useBackground: z.boolean().optional(),
  webSearch: z.boolean().optional(),
  /** Topics dashboard (13 Dec): "" clears it. */
  topic: z.string().trim().max(40).optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), "Nothing to change.");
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
  kind: z.enum(["chat", "question", "branch", "answer"]),
  conversationId: z.string(),
  conversationTitle: z.string(),
  emoji: z.string().nullable(),
  text: z.string(),
  /** question: the main-chat message; branch: the branch thread; answer: the message (main chat) or its branch. */
  messageId: z.string().nullable(),
  threadId: z.string().nullable(),
  /** Nested side chats (12 Dec): the names of the side chats above this one, outermost first. */
  path: z.array(z.string()).optional(),
});
export type SearchHit = z.infer<typeof SearchHit>;
export const SearchResponse = z.object({ hits: z.array(SearchHit) });
export type SearchResponse = z.infer<typeof SearchResponse>;

/** Study week (8e): when you asked something in the last 8 days. */
export const ActivityResponse = z.object({ askedAt: z.array(z.string()) });
export type ActivityResponse = z.infer<typeof ActivityResponse>;

/** Step 5 (F5): the key points and the branch (its topic may have been filled in). */
export const KeyPointsResponse = z.object({ keyPoints: KeyPoints, thread: Thread });
export type KeyPointsResponse = z.infer<typeof KeyPointsResponse>;

/** Step 5 (F6): every branch in every chat, for the revision page. */
export const RevisionItem = z.object({
  thread: Thread,
  conversationId: z.string(),
  conversationTitle: z.string(),
  emoji: z.string().nullable(),
  keyPoints: KeyPoints.nullable(),
  /** Answers in the branch: a branch with none has nothing to make key points from. */
  answers: z.number().int(),
  /** The start of the branch's first answer (for the peek in the margin). */
  firstAnswer: z.string().nullable(),
  /** Nested side chats (12 Dec): the names of the side chats above this one, outermost first. */
  path: z.array(z.string()).optional(),
});
export type RevisionItem = z.infer<typeof RevisionItem>;
/** Main page E: a note on the Revision page, with the chat and the question it belongs to. */
export const NoteItem = Note.extend({
  conversationTitle: z.string(),
  emoji: z.string().nullable(),
  question: z.string().nullable(),
});
export type NoteItem = z.infer<typeof NoteItem>;
export const RevisionResponse = z.object({ items: z.array(RevisionItem), notes: z.array(NoteItem) });
export type RevisionResponse = z.infer<typeof RevisionResponse>;

/** B, Test me (11 Dec): three short questions from a branch's key points; your replies checked in one call. */
export const QuizResponse = z.object({ questions: z.array(z.string()) });
export type QuizResponse = z.infer<typeof QuizResponse>;
export const CheckQuizBody = z.object({
  items: z.array(z.object({ question: z.string().min(1).max(600), reply: z.string().max(2000) })).min(1).max(5),
});
export type CheckQuizBody = z.infer<typeof CheckQuizBody>;
export const QuizResult = z.object({ verdict: z.enum(["right", "partly", "wrong"]), note: z.string() });
export type QuizResult = z.infer<typeof QuizResult>;
export const CheckQuizResponse = z.object({ results: z.array(QuizResult) });
export type CheckQuizResponse = z.infer<typeof CheckQuizResponse>;

/**
 * Branch names (11 Dec): a short automatic name like "explain" says little on its own, so it is shown with the words
 * it came from: "embeddings: explain". Only on screen: the saved name is unchanged, and a name you typed is shown as it is.
 */
export function branchName(t: Pick<Thread, "title" | "titleSource" | "anchor">): string {
  const quote = t.anchor?.quote.replace(/\s+/g, " ").trim();
  if (t.titleSource !== "auto" || !quote || t.title === "New branch") return t.title;
  if (t.title.toLowerCase().includes(quote.slice(0, 24).toLowerCase())) return t.title;
  // "explain", "what about this": a longer question names itself.
  if (t.title.trim().split(/\s+/).length > 3) return t.title;
  const short = quote.length > 32 ? `${quote.slice(0, 30).trimEnd()}…` : quote;
  return `${short}: ${t.title}`;
}

/**
 * Phase 1a slice 1 (16 Dec): your subjects and the books you add to them.
 * A book is read once into pages; the PDF itself stays on the computer running the app.
 */
export const ExamKind = z.enum(["university", "competitive"]);
export type ExamKind = z.infer<typeof ExamKind>;
export const MaterialStatus = z.enum(["uploading", "reading", "ready", "scanned", "failed"]);
export type MaterialStatus = z.infer<typeof MaterialStatus>;
export const Material = z.object({
  id: z.string(),
  subjectId: z.string(),
  name: z.string(),
  fileName: z.string(),
  bytes: z.number().int(),
  /** The PDF pages you chose to read; null means from the start, or to the end. */
  pageFrom: z.number().int().nullable(),
  pageTo: z.number().int().nullable(),
  status: MaterialStatus,
  error: z.string().nullable(),
  /** Pages read, and how many of them are practice pages (review questions, key terms, exercises). */
  pageCount: z.number().int(),
  practicePages: z.number().int(),
  firstPdfPage: z.number().int().nullable(),
  lastPdfPage: z.number().int().nullable(),
  /** printed page = PDF page + offset. found: the app found the book's own numbers; you: you set them. */
  pageOffset: z.number().int().nullable(),
  offsetSource: z.enum(["found", "you"]).nullable(),
  createdAt: z.string(),
});
export type Material = z.infer<typeof Material>;
/** Phase 1a slice 2 (16 Dec): a syllabus topic, and the pages that teach it. */
export const TopicStatus = z.enum(["not_started", "taught", "checked", "revised"]);
export type TopicStatus = z.infer<typeof TopicStatus>;
export const TopicPage = z.object({
  materialId: z.string(),
  pdfPage: z.number().int(),
  printedPage: z.number().int().nullable(),
  /** ai: linked by Claude; you: added by you (a new linking run keeps it). */
  source: z.enum(["ai", "you"]),
});
export type TopicPage = z.infer<typeof TopicPage>;
export const SyllabusTopic = z.object({
  id: z.string(),
  unit: z.string().nullable(),
  title: z.string(),
  source: z.enum(["ai", "you"]),
  status: TopicStatus,
  pages: z.array(TopicPage),
  /** Phase 1a slice 5: right Check yourself answers in this topic's chats (CHECKS_TO_PASS marks it checked). */
  checksRight: z.number().int(),
});
export type SyllabusTopic = z.infer<typeof SyllabusTopic>;
/** What a Claude call cost: the model and its tokens. model is null for fake answers. */
export const CallUsage = z.object({
  model: z.string().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  at: z.string(),
});
export type CallUsage = z.infer<typeof CallUsage>;

export const Subject = z.object({
  id: z.string(),
  name: z.string(),
  examKind: ExamKind,
  /** Your exam's own name, such as "First MBBS, NTRUHS" or "GATE". */
  examName: z.string().nullable(),
  /** Worked numerical problems matter in this subject (engineering, physics, chemistry). */
  numericals: z.boolean(),
  createdAt: z.string(),
  materials: z.array(Material),
  /** Phase 1a slice 2 (16 Dec): the syllabus as topics, in order, and what making and linking them cost. */
  hasSyllabus: z.boolean(),
  topics: z.array(SyllabusTopic),
  syllabusUsage: CallUsage.nullable(),
  linkUsage: CallUsage.nullable(),
});
export type Subject = z.infer<typeof Subject>;
export const LibraryResponse = z.object({ subjects: z.array(Subject) });
export type LibraryResponse = z.infer<typeof LibraryResponse>;

/**
 * Part B (19 Dec): smarter search. available: the server has a Voyage key. Per subject: its teaching pages, how many
 * are prepared (have a vector), and the rough tokens still to send.
 */
export const PrepareState = z.object({ pages: z.number().int(), embedded: z.number().int(), todo: z.number().int(), tokens: z.number().int() });
export type PrepareState = z.infer<typeof PrepareState>;
export const SmartSearchResponse = z.object({
  available: z.boolean(),
  on: z.boolean(),
  model: z.string().nullable(),
  subjects: z.array(PrepareState.extend({ subjectId: z.string() })),
});
export type SmartSearchResponse = z.infer<typeof SmartSearchResponse>;
export const SmartSearchBody = z.object({ on: z.boolean() });
export type SmartSearchBody = z.infer<typeof SmartSearchBody>;
export const PrepareResponse = z.object({ embedded: z.number().int(), tokens: z.number().int(), state: PrepareState });
export type PrepareResponse = z.infer<typeof PrepareResponse>;
export const SubjectBody = z.object({
  name: z.string().trim().min(1).max(80),
  examKind: ExamKind,
  examName: z.string().trim().max(80).nullable().optional(),
  numericals: z.boolean().optional(),
});
export type SubjectBody = z.infer<typeof SubjectBody>;
export const SubjectResponse = z.object({ subject: Subject });
export const MaterialResponse = z.object({ material: Material });
export type MaterialResponse = z.infer<typeof MaterialResponse>;
/** Adding a book: the PDF is the request body; these come in the address. Pages are PDF page numbers. */
export const AddMaterialQuery = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    file: z.string().trim().min(1).max(200),
    from: z.coerce.number().int().min(1).max(100000).optional(),
    to: z.coerce.number().int().min(1).max(100000).optional(),
  })
  .refine((q) => !q.from || !q.to || q.to >= q.from, { message: "The last page comes before the first." });
export type AddMaterialQuery = z.infer<typeof AddMaterialQuery>;
export const MaterialPage = z.object({
  pdfPage: z.number().int(),
  printedPage: z.number().int().nullable(),
  practice: z.boolean(),
  /** The page's first words, to recognise it. */
  preview: z.string(),
});
export type MaterialPage = z.infer<typeof MaterialPage>;
export const MaterialPagesResponse = z.object({ material: Material, pages: z.array(MaterialPage) });
export type MaterialPagesResponse = z.infer<typeof MaterialPagesResponse>;
/** Fixing page numbers: "PDF page 17 is the book's page 1". */
export const PageNumbersBody = z.object({
  pdfPage: z.number().int().min(1).max(100000),
  printedPage: z.number().int().min(1).max(100000),
});
export type PageNumbersBody = z.infer<typeof PageNumbersBody>;

/** Phase 1a slice 2 (16 Dec): the syllabus text, pasted or taken from a PDF. */
export const SYLLABUS_MAX = 30_000;
export const SyllabusBody = z.object({ text: z.string().trim().min(1).max(SYLLABUS_MAX) });
export type SyllabusBody = z.infer<typeof SyllabusBody>;
export const SyllabusTextResponse = z.object({ text: z.string() });
export type SyllabusTextResponse = z.infer<typeof SyllabusTextResponse>;
/**
 * Your edited topic list, in order. A topic with an id keeps its pages; one without is new. from: topics whose pages
 * this one also takes (merging two topics, or splitting one). Topics left out are removed.
 */
export const TopicsBody = z.object({
  topics: z
    .array(
      z.object({
        id: z.string().optional(),
        unit: z.string().trim().max(120).nullable(),
        title: z.string().trim().min(1).max(160),
        from: z.array(z.string()).max(20).optional(),
      }),
    )
    .max(300),
});
export type TopicsBody = z.infer<typeof TopicsBody>;
/** The pages you choose for a topic, in order. */
export const TopicPagesBody = z.object({
  pages: z.array(z.object({ materialId: z.string(), pdfPage: z.number().int().min(1) })).max(40),
});
export type TopicPagesBody = z.infer<typeof TopicPagesBody>;

// ---------- Phase 1a slice 3 (16 Dec): search ----------

export const BookSearchBody = z.object({
  query: z.string().trim().min(1).max(500),
  /** Also search the textbook terms Claude Haiku finds for the question (billed, about 0.007 cents). */
  terms: z.boolean().optional(),
});
export type BookSearchBody = z.infer<typeof BookSearchBody>;

export const BookSearchHit = z.object({
  materialId: z.string(),
  bookName: z.string(),
  pdfPage: z.number().int(),
  printedPage: z.number().int().nullable(),
  score: z.number(),
  /** A short piece of the page; the parts with hit true match the search. */
  snippet: z.array(z.object({ text: z.string(), hit: z.boolean() })),
});
export type BookSearchHit = z.infer<typeof BookSearchHit>;

export const BookSearchResponse = z.object({
  hits: z.array(BookSearchHit),
  /** Pages searched: the subject's read books, without review and key-term pages. */
  searched: z.number().int(),
  /** Claude Haiku's textbook terms, when asked for. */
  terms: z.array(z.string()).nullable(),
  /** Set when the terms could not be found and only the student's words were searched. */
  termsError: z.string().nullable(),
  usage: CallUsage.nullable(),
});
export type BookSearchResponse = z.infer<typeof BookSearchResponse>;

// ---------- Phase 1a slice 4 (16 Dec): teaching from the books ----------

/** Teach me this topic: the new chat, and the first question to ask in it. */
export const TeachResponse = CreatedConversation.extend({ question: z.string() });
export type TeachResponse = z.infer<typeof TeachResponse>;

// ---------- Phase 1a slice 5 (16 Dec): exam practice and progress ----------

/** A Check yourself answer in a topic's chat: right or not. Enough right answers mark the topic checked. */
export const TopicCheckBody = z.object({ right: z.boolean() });
export type TopicCheckBody = z.infer<typeof TopicCheckBody>;
export const TopicCheckResponse = z.object({ status: TopicStatus, checksRight: z.number().int() });
export type TopicCheckResponse = z.infer<typeof TopicCheckResponse>;
/** Right Check yourself answers needed before a topic counts as checked. */
export const CHECKS_TO_PASS = 3;

// ---------- R5 (20 Dec): the subject map (connecting ideas) ----------

/** One fixed list of link types for now, in plain words. */
export const LINK_TYPES = ["causes", "leads to", "increases", "decreases", "is part of", "is a type of", "contrasts with", "is an example of", "needs"] as const;
export const MapLinkType = z.enum(LINK_TYPES);
export type MapLinkType = z.infer<typeof MapLinkType>;
export const MapSetting = z.object({ on: z.boolean() });
export type MapSetting = z.infer<typeof MapSetting>;
export const MapPage = z.object({ label: z.string(), materialId: z.string(), pdfPage: z.number().int() });
export type MapPage = z.infer<typeof MapPage>;
export const MapIdeaOut = z.object({ id: z.string(), name: z.string(), meaning: z.string(), page: MapPage.nullable() });
export type MapIdeaOut = z.infer<typeof MapIdeaOut>;
export const MapLinkOut = z.object({
  id: z.string(),
  fromId: z.string(),
  toId: z.string(),
  type: MapLinkType,
  /** you: made by the student; book: a link the book states, shown when the student asks for one they missed. */
  by: z.enum(["you", "book"]),
  verdict: z.enum(["supported", "not in book", "contradicts"]),
  reason: z.string(),
  bookWords: z.string(),
  page: MapPage.nullable(),
  /** Green links become revision cards. */
  card: z.object({ question: z.string(), answer: z.string() }).nullable(),
});
export type MapLinkOut = z.infer<typeof MapLinkOut>;
export const TopicMapOut = z.object({
  topicId: z.string(),
  title: z.string(),
  ideas: z.array(MapIdeaOut),
  links: z.array(MapLinkOut),
  /** Book links the student hasn't made or shown yet. */
  hidden: z.number().int(),
  usage: CallUsage.nullable(),
});
export type TopicMapOut = z.infer<typeof TopicMapOut>;
export const TopicMapResponse = z.object({ map: TopicMapOut.nullable() });
export type TopicMapResponse = z.infer<typeof TopicMapResponse>;
export const MapLinkBody = z.object({ fromId: z.string().min(1), type: MapLinkType, toId: z.string().min(1) });
export type MapLinkBody = z.infer<typeof MapLinkBody>;

/**
 * R6 the exam coach (20 Dec 2026): "Plan my study" on a subject. The coach (Claude Haiku) picks the order, the app
 * lays out the days, and the student approves the plan or asks for a change before it is saved.
 */
export const CoachSetting = z.object({ on: z.boolean() });
export type CoachSetting = z.infer<typeof CoachSetting>;
const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Give the date as YYYY-MM-DD.");
export const PlanBody = z.object({
  examDate: IsoDay,
  minutesPerDay: z.number().int().min(10, "Plan at least 10 minutes a day.").max(600, "Plan at most 10 hours a day."),
  /** Weekdays with no study: 0 Sunday … 6 Saturday. */
  daysOff: z.array(z.number().int().min(0).max(6)).max(6),
  note: z.string().trim().max(500).optional(),
});
export type PlanBody = z.infer<typeof PlanBody>;
export const PlanAnswerBody = z.union([z.object({ approve: z.literal(true) }), z.object({ change: z.string().trim().min(3, "Say what to change.").max(500) })]);
export type PlanAnswerBody = z.infer<typeof PlanAnswerBody>;
export const PlanItemOut = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new"), topicId: z.string(), title: z.string(), minutes: z.number().int() }),
  z.object({ kind: z.literal("revise"), topicId: z.string(), title: z.string(), minutes: z.number().int(), round: z.number().int() }),
  z.object({ kind: z.literal("buffer"), minutes: z.number().int(), topicIds: z.array(z.string()) }),
]);
export type PlanItemOut = z.infer<typeof PlanItemOut>;
export const StudyPlanOut = z.object({
  days: z.array(z.object({ date: IsoDay, items: z.array(PlanItemOut), minutes: z.number().int() })),
  dropped: z.array(z.object({ id: z.string(), title: z.string() })),
  bufferFrom: IsoDay.nullable(),
  notes: z.array(z.string()),
});
export type StudyPlanOut = z.infer<typeof StudyPlanOut>;
/** The coach's turn: a plan waiting for approval, saved, or ended without a plan (with the coach's words). */
export const CoachTurnOut = z.object({
  runId: z.string(),
  status: z.enum(["waiting", "saved", "ended"]),
  plan: StudyPlanOut.nullable(),
  examDate: IsoDay.nullable(),
  minutesPerDay: z.number().int().nullable(),
  /** If topics were left out: the fewest minutes a day that fit them all (null if no amount up to 10 hours does). */
  minutesToFitAll: z.number().int().nullable(),
  message: z.string(),
  usage: z.object({ inputTokens: z.number().int(), outputTokens: z.number().int(), usd: z.number(), modelCalls: z.number().int() }),
});
export type CoachTurnOut = z.infer<typeof CoachTurnOut>;
export const SavedPlanOut = z.object({
  examDate: IsoDay,
  minutesPerDay: z.number().int(),
  daysOff: z.array(z.number().int()),
  plan: StudyPlanOut,
  summary: z.string(),
  approvedAt: z.string(),
  /** New topics planned before today that are still not started: time to replan. */
  missed: z.array(z.object({ id: z.string(), title: z.string(), date: IsoDay })),
});
export type SavedPlanOut = z.infer<typeof SavedPlanOut>;
export const SavedPlanResponse = z.object({ plan: SavedPlanOut.nullable(), today: IsoDay });
export type SavedPlanResponse = z.infer<typeof SavedPlanResponse>;
/** R6 step 6: what the MCP server reads. A subject's topics with progress and why each is weak. */
export const TopicProgressResponse = z.object({
  topics: z.array(z.object({
    id: z.string(),
    title: z.string(),
    unit: z.string().nullable(),
    status: z.enum(["not_started", "taught", "checked", "revised"]),
    learnedOn: IsoDay.nullable(),
    weakBecause: z.array(z.string()),
  })),
});
export type TopicProgressResponse = z.infer<typeof TopicProgressResponse>;
/** A topic's revision cards and a few of its book pages, for making new cards from the book. */
export const CardMaterialResponse = z.object({
  topic: z.string(),
  subject: z.string(),
  cards: z.array(z.object({ question: z.string(), answer: z.string(), page: z.string().nullable() })),
  pages: z.array(z.object({ label: z.string(), text: z.string() })),
});
export type CardMaterialResponse = z.infer<typeof CardMaterialResponse>;
/** R6 step 7: Google Calendar and Drive. configured: the student has put a Google OAuth client in .env. */
export const GoogleStatus = z.object({ configured: z.boolean(), connected: z.boolean(), connectedAt: z.string().nullable() });
export type GoogleStatus = z.infer<typeof GoogleStatus>;
/** What a subject has sent to Google: its plan's events, and each topic's notes Doc (the latest). */
export const GoogleSentResponse = z.object({
  plan: z.object({ at: z.string(), events: z.number().int(), approvedAt: z.string(), link: z.string().nullable() }).nullable(),
  notes: z.array(z.object({ topicId: z.string(), at: z.string(), link: z.string().nullable() })),
});
export type GoogleSentResponse = z.infer<typeof GoogleSentResponse>;
export const ToCalendarResponse = z.object({ added: z.number().int(), of: z.number().int(), error: z.string().nullable(), link: z.string().nullable() });
export type ToCalendarResponse = z.infer<typeof ToCalendarResponse>;
export const ToDriveResponse = z.object({ link: z.string().nullable(), as: z.enum(["markdown", "text"]) });
export type ToDriveResponse = z.infer<typeof ToDriveResponse>;
