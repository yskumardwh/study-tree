import { CheckAnswerBody, MyAnswerSetting, MapSetting, TopicMapResponse, type MapLinkBody,
  CoachSetting, CoachTurnOut, SavedPlanResponse, type PlanAnswerBody, type PlanBody,
  GoogleStatus, GoogleSentResponse, ToCalendarResponse, ToDriveResponse,
  PrepareResponse,
  SmartSearchResponse,
  SuggestTopicsResponse,
  RenameTopicResponse,
  MessageResponse,
  BackupStatus,
  BackupMade,
  MarkdownExport,
  ActivityResponse,
  CheckQuizResponse,
  QuizResponse,
  ConversationDetail,
  ConversationList,
  ConversationResponse,
  CreatedConversation,
  HealthResponse,
  KeyPointsResponse,
  NoteResponse,
  BringBackDraftResponse,
  PersonaResponse,
  Profile,
  RevisionResponse,
  SearchResponse,
  StreamEvent,
  RunningNoteResponse,
  type EditRunningNoteBody,
  ThreadDetail,
  ThreadResponse,
  type Anchor,
  type CheckQuizBody,
  type CreateConversationBody,
  type PersonaBody,
  type SendMessageBody,
  LibraryResponse,
  MaterialPagesResponse,
  MaterialResponse,
  SubjectResponse,
  type Material,
  type PageNumbersBody,
  type SubjectBody,
  SyllabusTextResponse,
  BookSearchResponse,
  TeachResponse,
  TopicCheckResponse,
  type BookSearchBody,
  type SyllabusBody,
  type TopicPagesBody,
  type TopicsBody,
} from "@study-tree/contracts";

/** Every call to the local server goes through here, checked against the shared contracts. */

async function getJson<T>(url: string, schema: { parse(v: unknown): T }, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const reason = await res.json().catch(() => null) as { error?: string } | null;
    throw new Error(reason?.error ?? `HTTP ${res.status}`);
  }
  return schema.parse(await res.json());
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  health: () => getJson("/api/health", HealthResponse),
  listConversations: () => getJson("/api/conversations", ConversationList),
  createConversation: (setup?: CreateConversationBody) =>
    getJson("/api/conversations", CreatedConversation, setup ? jsonBody("POST", setup) : { method: "POST" }),
  getConversation: (id: string) => getJson(`/api/conversations/${id}`, ConversationDetail),
  createBranch: (mainThreadId: string, anchor: Anchor) =>
    getJson(`/api/threads/${mainThreadId}/branches`, ThreadResponse, jsonBody("POST", anchor)),
  getThread: (id: string) => getJson(`/api/threads/${id}`, ThreadDetail),
  renameConversation: (id: string, title: string) =>
    getJson(`/api/conversations/${id}`, ConversationResponse, jsonBody("PATCH", { title })),
  updateConversation: (id: string, change: { emoji?: string; pinned?: boolean; personaId?: string; goal?: string; useBackground?: boolean; webSearch?: boolean; topic?: string }) =>
    getJson(`/api/conversations/${id}`, ConversationResponse, jsonBody("PATCH", change)),
  /** 4a: Claude names the chat (once; does nothing if it is already named). */
  nameConversation: (id: string) =>
    getJson(`/api/conversations/${id}/name`, ConversationResponse, { method: "POST" }),
  search: (q: string, signal?: AbortSignal) =>
    getJson(`/api/search?q=${encodeURIComponent(q)}`, SearchResponse, signal ? { signal } : undefined),
  activity: () => getJson("/api/activity", ActivityResponse),
  renameThread: (id: string, title: string) =>
    getJson(`/api/threads/${id}`, ThreadResponse, jsonBody("PATCH", { title })),
  /** Step 5: your topic for a branch ("" clears it). */
  setTopic: (id: string, topic: string) =>
    getJson(`/api/threads/${id}`, ThreadResponse, jsonBody("PATCH", { topic })),
  /** Step 5 (F5): one billed Claude call. */
  makeKeyPoints: (id: string) => getJson(`/api/threads/${id}/key-points`, KeyPointsResponse, { method: "POST" }),
  /** Fix 2: true when the empty branch was removed. */
  dropEmptyBranch: async (id: string) => (await fetch(`/api/threads/${id}`, { method: "DELETE" }).catch(() => null))?.status === 204,
  /** B, Test me: two small Claude calls. */
  quiz: (id: string) => getJson(`/api/threads/${id}/quiz`, QuizResponse, { method: "POST" }),
  checkQuiz: (id: string, items: CheckQuizBody["items"]) =>
    getJson(`/api/threads/${id}/quiz/check`, CheckQuizResponse, jsonBody("POST", { items })),
  markRevised: (id: string) => getJson(`/api/threads/${id}/revised`, ThreadResponse, { method: "POST" }),
  revision: () => getJson("/api/revision", RevisionResponse),
  /** Main page E: your notes (no Claude calls). */
  addNote: (messageId: string, note: { start: number; end: number; quote: string; body: string }) =>
    getJson(`/api/messages/${messageId}/notes`, NoteResponse, jsonBody("POST", note)),
  /** Topics dashboard (13 Dec): rename or merge a topic (no Claude call); suggest topics (one small Claude call per chat). */
  renameTopic: (from: string, to: string) => getJson("/api/topics/rename", RenameTopicResponse, jsonBody("POST", { from, to })),
  suggestTopics: () => getJson("/api/topics/suggest", SuggestTopicsResponse, { method: "POST" }),
  /** Backup (13 Dec): no Claude calls. */
  backupStatus: () => getJson("/api/backup", BackupStatus),
  backupNow: () => getJson("/api/backup", BackupMade, { method: "POST" }),
  /** Long chats (13 Dec): a thread's running note, and whether it is being updated now; your edit (no Claude calls). */
  runningNote: (threadId: string) => getJson(`/api/threads/${threadId}/running-note`, RunningNoteResponse),
  editRunningNote: (threadId: string, note: EditRunningNoteBody) =>
    getJson(`/api/threads/${threadId}/running-note`, RunningNoteResponse, jsonBody("PUT", note)),
  exportMarkdown: () => getJson("/api/export/markdown", MarkdownExport, { method: "POST" }),
  /** Answer again (13 Dec): show another version of an answer (no Claude call). */
  showVersion: (messageId: string, n: number) => getJson(`/api/messages/${messageId}/show`, MessageResponse, jsonBody("POST", { n })),
  /** 13 Dec: delete one version of an answer (never the only one). */
  deleteVersion: (messageId: string, n: number) => getJson(`/api/messages/${messageId}/versions/${n}`, MessageResponse, { method: "DELETE" }),
  /** Bring back (12 Dec): save a side chat's lesson (no Claude call); draft one (one small Claude call). */
  bringBack: (threadId: string, body: string) => getJson(`/api/threads/${threadId}/bring-back`, NoteResponse, jsonBody("PUT", { body })),
  bringBackDraft: (threadId: string) => getJson(`/api/threads/${threadId}/bring-back/draft`, BringBackDraftResponse, { method: "POST" }),
  editNote: (id: string, body: string) => getJson(`/api/notes/${id}`, NoteResponse, jsonBody("PATCH", { body })),
  deleteNote: async (id: string) => {
    const res = await fetch(`/api/notes/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  },
  /** Personas (11 Dec): About you and your own personas (no Claude calls). */
  profile: () => getJson("/api/profile", Profile),
  setBackground: async (background: string) => {
    const res = await fetch("/api/profile/background", jsonBody("PUT", { background }));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  },
  addPersona: (body: PersonaBody) => getJson("/api/personas", PersonaResponse, jsonBody("POST", body)),
  editPersona: (id: string, body: PersonaBody) => getJson(`/api/personas/${id}`, PersonaResponse, jsonBody("PATCH", body)),
  // Phase 1a slice 1 (16 Dec): subjects and books.
  library: () => getJson("/api/library", LibraryResponse),
  createSubject: (body: SubjectBody) => getJson("/api/subjects", SubjectResponse, jsonBody("POST", body)),
  updateSubject: (id: string, body: SubjectBody) => getJson(`/api/subjects/${id}`, SubjectResponse, jsonBody("PUT", body)),
  removeSubject: (id: string) => removeAt(`/api/subjects/${id}`),
  materialPages: (id: string) => getJson(`/api/materials/${id}/pages`, MaterialPagesResponse),
  setPageNumbers: (id: string, body: PageNumbersBody) =>
    getJson(`/api/materials/${id}/page-numbers`, MaterialResponse, jsonBody("PUT", body)),
  removeMaterial: (id: string) => removeAt(`/api/materials/${id}`),
  // Phase 1a slice 2 (16 Dec): syllabus to topics, and topics to pages.
  syllabusText: (subjectId: string) => getJson(`/api/subjects/${subjectId}/syllabus`, SyllabusTextResponse),
  /** A syllabus PDF read into text, for you to check before topics are made. */
  syllabusFromPdf: (file: File) =>
    getJson("/api/syllabus/read-pdf", SyllabusTextResponse, { method: "POST", headers: { "content-type": "application/pdf" }, body: file }),
  makeTopics: (subjectId: string, body: SyllabusBody) => getJson(`/api/subjects/${subjectId}/syllabus`, SubjectResponse, jsonBody("POST", body)),
  saveTopics: (subjectId: string, body: TopicsBody) => getJson(`/api/subjects/${subjectId}/topics`, SubjectResponse, jsonBody("PUT", body)),
  linkTopics: (subjectId: string) => getJson(`/api/subjects/${subjectId}/link`, SubjectResponse, { method: "POST" }),
  setTopicPages: (topicId: string, body: TopicPagesBody) => getJson(`/api/topics/${topicId}/pages`, SubjectResponse, jsonBody("PUT", body)),
  // Phase 1a slice 4 (16 Dec): Teach me this topic: a new chat for it, and its first question.
  /** Phase 1a slice 5: a Check yourself answer in a topic's chat. */
  checkTopic: (topicId: string, right: boolean) =>
    getJson(`/api/topics/${topicId}/check`, TopicCheckResponse, jsonBody("POST", { right })),
  teachTopic: (topicId: string) => getJson(`/api/topics/${topicId}/teach`, TeachResponse, { method: "POST" }),
  // Phase 1a slice 3 (16 Dec): search a subject's books.
  searchBooks: (subjectId: string, body: BookSearchBody) =>
    getJson(`/api/subjects/${subjectId}/search`, BookSearchResponse, jsonBody("POST", body)),
  // Part B (19 Dec): smarter search: the setting, and preparing a subject's books (the paid step).
  smartSearch: () => getJson("/api/smart-search", SmartSearchResponse),
  /** R2: the Check my answer switch. */
  myAnswer: () => getJson("/api/check-my-answer", MyAnswerSetting),
  setMyAnswer: (on: boolean) => getJson("/api/check-my-answer", MyAnswerSetting, jsonBody("PUT", { on })),
  // R5: Connect the ideas.
  subjectMap: () => getJson("/api/subject-map", MapSetting),
  setSubjectMap: (on: boolean) => getJson("/api/subject-map", MapSetting, jsonBody("PUT", { on })),
  topicMap: (topicId: string) => getJson(`/api/topics/${topicId}/map`, TopicMapResponse),
  makeTopicMap: (topicId: string) => getJson(`/api/topics/${topicId}/map`, TopicMapResponse, { method: "POST" }),
  addMapLink: (topicId: string, body: MapLinkBody) => getJson(`/api/topics/${topicId}/map/links`, TopicMapResponse, jsonBody("POST", body)),
  deleteMapLink: (linkId: string) => getJson(`/api/map-links/${linkId}`, TopicMapResponse, { method: "DELETE" }),
  revealMapLink: (topicId: string) => getJson(`/api/topics/${topicId}/map/reveal`, TopicMapResponse, { method: "POST" }),
  // R6: Plan my study.
  coach: () => getJson("/api/coach", CoachSetting),
  setCoach: (on: boolean) => getJson("/api/coach", CoachSetting, jsonBody("PUT", { on })),
  studyPlan: (subjectId: string) => getJson(`/api/subjects/${subjectId}/plan`, SavedPlanResponse),
  makeStudyPlan: (subjectId: string, body: PlanBody) => getJson(`/api/subjects/${subjectId}/plan`, CoachTurnOut, jsonBody("POST", body)),
  // R6 step 7: Google Calendar and Drive.
  google: () => getJson("/api/google", GoogleStatus),
  disconnectGoogle: () => getJson("/api/google/disconnect", GoogleStatus, { method: "POST" }),
  googleSent: (subjectId: string) => getJson(`/api/subjects/${subjectId}/google`, GoogleSentResponse),
  planToCalendar: (subjectId: string) => getJson(`/api/subjects/${subjectId}/plan/to-calendar`, ToCalendarResponse, { method: "POST" }),
  notesToDrive: (topicId: string) => getJson(`/api/topics/${topicId}/notes/to-drive`, ToDriveResponse, { method: "POST" }),
  answerStudyPlan: (runId: string, body: PlanAnswerBody) => getJson(`/api/coach/runs/${runId}`, CoachTurnOut, jsonBody("POST", body)),
  setSmartSearch: (on: boolean) => getJson("/api/smart-search", SmartSearchResponse, jsonBody("PUT", { on })),
  prepareSearch: (subjectId: string) => getJson(`/api/subjects/${subjectId}/prepare-search`, PrepareResponse, { method: "POST" }),
  deletePersona: async (id: string) => {
    const res = await fetch(`/api/personas/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  },
};

/**
 * Sends a question (or "try again" for the last unanswered one) and calls onEvent
 * for each server-sent event until the stream ends. Answer check (19 Dec): when the finished answer is still being
 * checked, this returns at "done" as before, and goes on reading in the background for the "check" event.
 */
export async function sendMessage(
  threadId: string,
  body: SendMessageBody | CheckAnswerBody,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  // R2: Check my answer has its own route; it streams the same events, with its steps.
  const res = await fetch(`/api/threads/${threadId}/${"myAnswer" in body ? "check-answer" : "messages"}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const reason = await res.json().catch(() => null) as { error?: string } | null;
    throw new Error(reason?.error ?? `HTTP ${res.status}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  /** Reads events until one that ends the stream, and returns it; null if the connection closed first. */
  async function readUntil(last: (event: StreamEvent) => boolean): Promise<StreamEvent | null> {
    for (;;) {
      let cut = buffer.indexOf("\n\n");
      while (cut !== -1) {
        const chunk = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        if (chunk.startsWith("data: ")) {
          const event = StreamEvent.parse(JSON.parse(chunk.slice(6)));
          onEvent(event);
          if (last(event)) return event;
        }
        cut = buffer.indexOf("\n\n");
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += value;
    }
  }
  // "done" and "error" end the answer. Stop there instead of waiting for the connection to close,
  // which can take up to half a second through the dev proxy; a question sent meanwhile was ignored.
  const ended = await readUntil((e) => e.type === "done" || e.type === "error" || e.type === "check");
  if (ended?.type === "done" && ended.message.contextInfo?.answerCheck?.status === "checking") {
    // The check follows within seconds; the next question can already be asked meanwhile.
    void readUntil((e) => e.type === "check")
      .catch(() => null)
      .finally(() => void reader.cancel().catch(() => undefined));
    return;
  }
  await reader.cancel().catch(() => undefined);
}

/** Removes a subject or a book on the server. Already gone (404) counts as done. */
async function removeAt(url: string): Promise<void> {
  const res = await fetch(url, { method: "DELETE" });
  if (!res.ok && res.status !== 404) {
    const reason = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(reason?.error ?? `HTTP ${res.status}`);
  }
}

/** The address that opens a book in the browser's own PDF viewer at a PDF page. */
export const bookPageUrl = (materialId: string, pdfPage: number) => `/api/materials/${materialId}/file#page=${pdfPage}`;

/**
 * Phase 1a slice 1 (16 Dec): adds a book. The PDF goes as the request body, streamed by the browser;
 * XMLHttpRequest rather than fetch, because only it reports upload progress (a textbook can be hundreds of MB).
 */
export function uploadBook(
  subjectId: string,
  file: File,
  opts: { name?: string | undefined; from?: number | undefined; to?: number | undefined },
  onProgress: (fraction: number) => void,
): Promise<Material> {
  const q = new URLSearchParams({ file: file.name });
  if (opts.name) q.set("name", opts.name);
  if (opts.from) q.set("from", String(opts.from));
  if (opts.to) q.set("to", String(opts.to));
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/subjects/${subjectId}/materials?${q}`);
    xhr.setRequestHeader("content-type", "application/pdf");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON: reported below
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(MaterialResponse.parse(body).material);
      reject(new Error((body as { error?: string } | null)?.error ?? `The book could not be added (HTTP ${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error("The upload stopped. Check that the app is still running, then try again."));
    xhr.send(file);
  });
}
