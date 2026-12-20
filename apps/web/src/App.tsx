import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent } from "react";
import { CheckAnswerBody, DEFAULT_PERSONA_ID, MAX_BRANCH_DEPTH, type Anchor, type Conversation as Chat, type Persona, type PersonaBody, type Profile, type Note, type NoteItem, type Usage, type Conversation, type HealthResponse, type KeyPoints, type Message, type RunningNote, type RedoHow, type RevisionItem, type SearchHit, type SendMessageBody, type SourceVersion, type Thread } from "@study-tree/contracts";
import { api } from "./api.ts";
import { BookChatTag } from "./BookChatTag.tsx";
import { TopicCheck } from "./TeachingBlocks.tsx";
import { BranchPanel, savedBranchWidth } from "./BranchPanel.tsx";
import { ChatMap } from "./ChatMap.tsx";
import { applyMarks, clearMarks, flashRange, markAt, type Mark } from "./marks.ts";
import { groupKey, MarginNotes, type BranchInfo, type Peek } from "./MarginNotes.tsx";
import { answerOf, foldedQuestions, readFold, saveFold, sentencesOf } from "./fold.ts";
import { branchName } from "./names.ts";
import { lineYOf, marginFits, useMarginBranch } from "./marginBranch.ts";
import { readPlaces, savePlace, type Place } from "./places.ts";
import { isDue, RevisionPage } from "./RevisionPage.tsx";
import { TopicsPage } from "./TopicsPage.tsx";
import { LibraryPage } from "./LibraryPage.tsx";
import { SearchPalette } from "./SearchPalette.tsx";
import { StudyCards, type CardsSource } from "./StudyCards.tsx";
import { Rail, Sidebar, SIDE_DEFAULT, SIDE_MAX, SIDE_MIN } from "./Sidebar.tsx";
import { buildOutline, visibleOutline } from "./outline.ts";
import { Composer, MessageList, shortQuote } from "./parts.tsx";
import { usageDetail, usageText, addUsage } from "./cost.ts";
import { NoteBox } from "./notes.tsx";
import { AboutCard, AboutYou, allPersonas, AnswerAs, ChatSetup, personaOf, PersonaForm, sameSetup, type Setup } from "./persona.tsx";
import { locate } from "./marks.ts";
import { readHighlight, type PendingHighlight } from "./selection.ts";
import { useStreams, withMessage } from "./useStreamer.ts";
import { childMap, descendantIds, trailOf } from "./nesting.ts";
import { flashQuote } from "./stem.ts";
import { Icon } from "./Icon.tsx";
import { SaveMenu } from "./SaveMenu.tsx";
import { RunningNoteBar } from "./RunningNoteBar.tsx";
import { chatDoc } from "./saveDoc.ts";

type Health = { kind: "checking" } | { kind: "ok"; health: HealthResponse } | { kind: "down" };

interface Open {
  conversation: Conversation;
  mainThread: Thread;
  messages: Message[];
  branches: Thread[];
  /** Main page B: tokens so far, per model. */
  usage: Usage[];
  /** Main page E: your notes in this chat. */
  notes: Note[];
  /** Long chats (13 Dec): the main chat's running note. */
  runningNote?: RunningNote | null | undefined;
}

interface OpenBranch {
  thread: Thread;
  messages: Message[];
  keyPoints?: KeyPoints | null;
  /** 13 Dec: set when the side chat started on another version of its answer than the one shown. */
  source?: SourceVersion | null | undefined;
  /** Long chats (13 Dec). */
  runningNote?: RunningNote | null | undefined;
}

const LAST_CHAT = "study-tree:last-conversation";
const SIDE_HIDDEN = "study-tree:sidebar-hidden";
const SIDE_WIDTH = "study-tree:sidebar-width";
function savedSideWidth(): number {
  const n = Number(localStorage.getItem(SIDE_WIDTH));
  return Number.isFinite(n) && n >= SIDE_MIN && n <= SIDE_MAX ? n : SIDE_DEFAULT;
}
/** Item 10: below this width a branch hides the sidebar while it is open, to give the chat room. */
const ROOMY = 1360;
/** Side-space 3: one-click questions on a highlight. The words go into the question, so the branch's name says what it is about. */
export const QUICK_QUESTIONS = [
  { label: "Explain simply", ask: (q: string) => `Explain “${shortQuote(q)}” in simple words.` },
  { label: "Give an example", ask: (q: string) => `Give me a simple example of “${shortQuote(q)}”.` },
  { label: "Draw it", ask: (q: string) => `Draw a small diagram of “${shortQuote(q)}”.` },
];

const TEXT_SIZE = "study-tree:text-size";
/** Main page C: the branching tip was closed (or you made a branch), so it is not shown again. */
const TIP_DONE = "study-tree:tip-branch";
/** Personas: the one-time "Tell the AI a little about you" card was answered (written or skipped). */
const ABOUT_ASKED = "study-tree:about-asked";

const setupOf = (c: Chat): Setup => ({ personaId: c.personaId, goal: c.goal ?? "", useBackground: c.useBackground });
/** Main page E: notes sit beside the answer when the space left of the column is at least this wide. */
const NOTE_ROOM = 270;

/** Item 6 (UI pass 2): below this width the layout is the phone one. */
const PHONE = "(max-width: 699px)";

function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 8e: the last 7 days (today last), filled on days you asked something. */
function studyWeek(askedAt: string[], now = new Date()) {
  const asked = new Set(askedAt.map((t) => dayKey(new Date(t))));
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - i));
    const key = dayKey(d);
    return { date: key, asked: asked.has(key), today: i === 6 };
  });
  return { days, count: days.filter((d) => d.asked).length };
}

/** "claude-sonnet-5-5" → "Claude Sonnet 5.5" (item 8). */
export function modelName(health: HealthResponse): string {
  if (health.provider === "fake") return "Fake answers (no AI)";
  if (!health.model) return health.provider;
  const parts = health.model.split("-");
  const words = parts.filter((p) => !/^\d+$/.test(p)).map((p) => p[0]!.toUpperCase() + p.slice(1));
  const version = parts.filter((p) => /^\d+$/.test(p) && p.length < 4).join(".");
  return [...words, version].filter(Boolean).join(" ");
}

export function App() {
  const [health, setHealth] = useState<Health>({ kind: "checking" });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [branch, setBranch] = useState<OpenBranch | null>(null);
  const [pending, setPending] = useState<PendingHighlight | null>(null);
  const [view, setView] = useState<"chat" | "map">("chat");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [markHover, setMarkHover] = useState<string | null>(null);
  const [sideHidden, setSideHidden] = useState(() => localStorage.getItem(SIDE_HIDDEN) === "1");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [searching, setSearching] = useState(false);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [places, setPlaces] = useState<Record<string, Place>>(() => readPlaces());
  const [readingId, setReadingId] = useState<string | null>(null);
  const [askedAt, setAskedAt] = useState<string[]>([]);
  const [branchW, setBranchW] = useState<number | null>(() => savedBranchWidth());
  const [sideW, setSideW] = useState(() => savedSideWidth());
  // Step 5 (F6): the revision page replaces the chat while it is open.
  // R6 step 7: back from Google's sign-in (?google=...), open My books, where the plan and its Google buttons are.
  const [page, setPage] = useState<"chat" | "revision" | "topics" | "books">(() => (new URLSearchParams(window.location.search).has("google") ? "books" : "chat"));
  // Long chats 1a: bumped whenever what is unfolded changes (it is kept in localStorage per chat).
  const [foldVer, setFoldVer] = useState(0);
  // Long chats 1b: the question whose answer you are reading, once the question itself has scrolled away.
  const [stickyQ, setStickyQ] = useState<{ id: string; number: string; text: string } | null>(null);
  // 2a: the highlight under the mouse (its words and its note light up together).
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  // D (11 Dec): larger text on big screens; the column grows with it. Kept in this browser.
  const [largeText, setLargeText] = useState(() => localStorage.getItem(TEXT_SIZE) === "large");
  useEffect(() => {
    document.documentElement.classList.toggle("text-large", largeText);
    localStorage.setItem(TEXT_SIZE, largeText ? "large" : "normal");
  }, [largeText]);
  // B: the branch whose test was asked for from Revision.
  const [quizFor, setQuizFor] = useState<string | null>(null);
  /** E: the study cards on screen, if open. */
  const [cards, setCards] = useState<CardsSource | null>(null);
  // One-shot: once that branch is showing, its test has started (the child starts it before this runs).
  useEffect(() => {
    if (quizFor && branch?.thread.id === quizFor) setQuizFor(null);
  }, [branch?.thread.id, quizFor]);
  // A: the peek beside a highlight's leaves.
  const [peek, setPeek] = useState<Peek | null>(null);
  const [revision, setRevision] = useState<RevisionItem[] | null>(null);
  const [revNotes, setRevNotes] = useState<NoteItem[]>([]);
  // Main page C, E, fix 1.
  const [tipDone, setTipDone] = useState(() => localStorage.getItem(TIP_DONE) === "1");
  const [noteDraft, setNoteDraft] = useState<PendingHighlight | null>(null);
  const [notesSide, setNotesSide] = useState(false);
  const [menu, setMenu] = useState(false);
  // Personas (11 Dec): About you, your own personas, and the new chat's setup line.
  const [profile, setProfile] = useState<Profile | null>(null);
  const [setup, setSetup] = useState<Setup>({ personaId: DEFAULT_PERSONA_ID, goal: "", useBackground: true });
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutAsked, setAboutAsked] = useState(() => localStorage.getItem(ABOUT_ASKED) === "1");
  const [personaForm, setPersonaForm] = useState<{ persona?: Persona; from: "setup" | "answer-as" | "about" } | null>(null);
  const [answerAs, setAnswerAs] = useState(false);
  /** Save as PDF, Word or Markdown (13 Dec): the whole chat. */
  const [saveChat, setSaveChat] = useState(0); // 0: closed; each opening gets a new number (a fresh menu)
  const [answerAsPick, setAnswerAsPick] = useState<string | null>(null);
  const personas = useMemo(() => allPersonas(profile?.personas), [profile]);
  const hasBackground = (profile?.background ?? "") !== "";
  const phone = usePhone();
  const [winW, setWinW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setWinW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const streams = useStreams();
  const colRef = useRef<HTMLDivElement | null>(null);
  // Opening a chat (or the resume card) scrolls to where you were, not to the end.
  const restoreTo = useRef<string | null>(null);
  // 4a: ask Claude for a name at most once per chat per visit, even if it fails.
  const namingTried = useRef(new Set<string>());
  // Errors from actions that are not a stream (e.g. creating a branch).
  const [actionError, setActionError] = useState<string | null>(null);
  const msgsRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const marksRef = useRef<Mark[]>([]);
  // Nested side chats (12 Dec): the open side chat's answers, and the marks on them.
  const sideBoxRef = useRef<HTMLDivElement | null>(null);
  const sideMarksRef = useRef<Mark[]>([]);
  /** After going back up the trail: the side chat you came from, whose words light up in its parent. */
  const cameFrom = useRef<string | null>(null);
  // The sidebar was hidden by a branch opening (not by the learner): it comes back when the branch closes.
  const autoHidden = useRef(false);
  // Every switch of chat (or branch) gets a number; a slow load that finishes after a newer switch is ignored.
  const navSeq = useRef(0);
  const branchSeq = useRef(0);
  const creatingRef = useRef<Promise<Open> | null>(null);

  // A list that was asked for earlier but arrives later (e.g. before a pin was saved) is ignored.
  const listSeq = useRef(0);
  const refreshList = useCallback(async () => {
    const seq = ++listSeq.current;
    const { conversations } = await api.listConversations();
    if (seq === listSeq.current) setConversations(conversations);
    return conversations;
  }, []);

  const showSidebar = useCallback((show: boolean) => {
    autoHidden.current = false;
    setSideHidden(!show);
    localStorage.setItem(SIDE_HIDDEN, show ? "0" : "1");
  }, []);

  /** 1a: show a folded question (by its id or its answer's id). Everything that takes you somewhere calls this. */
  const reveal = useCallback((chatId: string, messageId: string | null | undefined) => {
    if (!messageId) return;
    const f = readFold(chatId);
    if (f.open.has(messageId)) return;
    f.open.add(messageId);
    f.closed.delete(messageId);
    saveFold(chatId, f);
    setFoldVer((v) => v + 1);
  }, []);

  const closeBranch = useCallback(() => {
    branchSeq.current += 1;
    setBranch(null);
    if (autoHidden.current) {
      autoHidden.current = false;
      setSideHidden(false);
    }
  }, []);

  const openConversation = useCallback(async (id: string) => {
    const seq = ++navSeq.current;
    setLoadError(null);
    setActionError(null);
    closeBranch();
    setPending(null);
    setNoteDraft(null);
    setMenu(false);
    setRenaming(null);
    const detail = await api.getConversation(id);
    if (seq !== navSeq.current) return;
    restoreTo.current = readPlaces()[id]?.messageId ?? null;
    setReadingId(null);
    setOpen(detail);
    localStorage.setItem(LAST_CHAT, id);
  }, [closeBranch, reveal]);

  /**
   * 4a: Claude names a chat once it has a real question and answer. Your own name is never replaced.
   * 13 Dec: a chat you named still gets a topic, unless you chose "No topic".
   */
  const nameIfNeeded = useCallback(async (c: Conversation) => {
    const needs = (x: Conversation) => x.titleSource === "auto" || (x.topic === null && x.topicSource === null);
    if (!needs(c) || namingTried.current.has(c.id)) return;
    namingTried.current.add(c.id);
    try {
      const { conversation } = await api.nameConversation(c.id);
      // Nothing to name from yet, or the call failed: try again after the next answer.
      if (needs(conversation)) namingTried.current.delete(c.id);
      if (conversation.titleSource === c.titleSource && conversation.topic === c.topic) return;
      setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
      listSeq.current += 1;
      setConversations((list) => list.map((x) => (x.id === conversation.id ? conversation : x)));
    } catch {
      // keep the current name
    }
  }, []);

  const refreshRevision = useCallback(() => {
    api.revision().then((r) => {
      setRevision(r.items);
      setRevNotes(r.notes);
    }).catch(() => undefined);
  }, []);

  const refreshActivity = useCallback(() => {
    api.activity().then((a) => setAskedAt(a.askedAt)).catch(() => undefined);
  }, []);

  useEffect(() => {
    api.health()
      .then((h) => setHealth({ kind: "ok", health: h }))
      .catch(() => setHealth({ kind: "down" }));
    const atStart = navSeq.current;
    refreshList()
      .then((list) => {
        // The learner already opened or started a chat while the list loaded: leave it alone.
        if (navSeq.current !== atStart) return;
        const last = localStorage.getItem(LAST_CHAT);
        const pick = list.find((c) => c.id === last) ?? list[0];
        if (pick) void openConversation(pick.id);
      })
      .catch(() => setLoadError("Could not load your chats. Is the server running?"));
    refreshActivity();
    refreshRevision();
  }, [refreshList, openConversation, refreshActivity, refreshRevision]);

  useEffect(() => {
    api.profile().then(setProfile).catch(() => undefined);
  }, []);

  // Personas: the setup line starts from the open chat (a new chat already has your last persona).
  useEffect(() => {
    if (open) setSetup(setupOf(open.conversation));
    else if (profile) setSetup((s) => ({ ...s, personaId: profile.lastPersonaId }));
  }, [open?.conversation.id, profile?.lastPersonaId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 4a for chats from before naming existed: named when you open them (if they have a real question).
  useEffect(() => {
    if (open && open.messages.some((m) => m.role === "assistant" && m.status === "complete")) void nameIfNeeded(open.conversation);
  }, [open?.conversation.id, nameIfNeeded]); // eslint-disable-line react-hooks/exhaustive-deps

  const mainStreaming = streams.streamingOf(open?.mainThread.id);
  const foldState = useMemo(() => (open ? readFold(open.conversation.id) : { open: new Set<string>(), closed: new Set<string>() }), [open?.conversation.id, foldVer]); // eslint-disable-line react-hooks/exhaustive-deps
  const folded = useMemo(() => foldedQuestions(open?.messages ?? [], foldState), [open?.messages, foldState]);
  const questionIds = (open?.messages ?? []).filter((m) => m.role === "user").map((m) => m.id);
  /** Part 1: older questions (all but the last two) that are open now: "Fold older" folds them. */
  const olderOpen = questionIds.slice(0, -2).some((id) => !folded.has(id));
  /** Is this message (a question or an answer) inside a folded exchange right now? Unknown messages count as hidden. */
  function hiddenNow(messageId: string): boolean {
    const ms = open?.messages ?? [];
    const i = ms.findIndex((m) => m.id === messageId);
    if (i < 0) return true;
    const q = ms[i]!.role === "user" ? ms[i] : ms[i - 1];
    return q !== undefined && folded.has(q.id);
  }
  /** Unfold only what is folded: going to a question that is open anyway must not keep it open for good. */
  function revealIfFolded(chatId: string, messageId: string | null | undefined) {
    if (messageId && (chatId !== open?.conversation.id || hiddenNow(messageId))) reveal(chatId, messageId);
  }
  function unfoldAll() {
    if (!open) return;
    saveFold(open.conversation.id, { open: new Set(questionIds), closed: new Set() });
    setFoldVer((v) => v + 1);
  }
  function foldOlder() {
    if (!open) return;
    // Forget what you opened (older questions fold again); what you folded by hand stays folded.
    saveFold(open.conversation.id, { open: new Set(), closed: readFold(open.conversation.id).closed });
    setFoldVer((v) => v + 1);
  }
  /** Part 1: fold any one question by hand (it stays folded until you open it). */
  function foldOne(questionId: string) {
    if (!open) return;
    const f = readFold(open.conversation.id);
    f.closed.add(questionId);
    f.open.delete(questionId);
    const a = answerOf(open.messages, questionId);
    if (a) f.open.delete(a.id);
    saveFold(open.conversation.id, f);
    setFoldVer((v) => v + 1);
  }
  // Side-space A: a branch opens in the margin when the chat area has room for it beside the column.
  // Nested side chats: the trail from level 1 down to the open side chat; the card sits by the level-1 words.
  const branchTrail = useMemo(() => (branch ? trailOf(branch.thread, open?.branches ?? []) : []), [branch?.thread, open?.branches]); // eslint-disable-line react-hooks/exhaustive-deps
  const branchTrailRef = useRef<Thread[]>([]);
  branchTrailRef.current = branchTrail;
  const rootId = branchTrail[0]?.id ?? null;
  const marginOn = branch !== null && !phone && page === "chat" && view === "chat" && marginFits(winW - (sideHidden ? 64 : sideW), largeText);
  const margin = useMarginBranch(marginOn, msgsRef, marks, rootId);
  // 2a: answers and key points per branch, for the margin notes.
  const branchInfo = useMemo(
    () => new Map<string, BranchInfo>((revision ?? []).map((i) => [
      i.thread.id,
      { answers: i.answers, points: i.keyPoints?.points ?? null, sentences: i.firstAnswer ? sentencesOf(i.firstAnswer) : [] },
    ])),
    [revision],
  );
  // Opening a branch in the margin brings its highlight into view, so the card sits beside it.
  useEffect(() => {
    if (!marginOn || !branch) return;
    const box = msgsRef.current;
    const y = rootId ? lineYOf(marksRef.current, rootId) : null;
    if (!box || y === null) return;
    const b = box.getBoundingClientRect();
    if (y < b.top + 40 || y > b.bottom - 40) box.scrollBy({ top: y - (b.top + b.height / 3) });
  }, [rootId, marginOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const sideStreaming = streams.streamingOf(branch?.thread.id);
  // Fix 2 (11 Dec): leaving a branch you never asked in removes it (the server keeps any branch with messages).
  const leaving = useRef<{ id: string; empty: boolean } | null>(null);
  useEffect(() => {
    const prev = leaving.current;
    leaving.current = branch ? { id: branch.thread.id, empty: branch.messages.length === 0 && !sideStreaming } : null;
    if (!prev?.empty || prev.id === branch?.thread.id) return;
    void api.dropEmptyBranch(prev.id).then((gone) => {
      if (!gone) return;
      setOpen((o) => {
        if (!o) return o;
        const gone = descendantIds(prev.id, o.branches).add(prev.id);
        return { ...o, branches: o.branches.filter((b) => !gone.has(b.id)) };
      });
      refreshRevision();
    });
  });

  // Nested side chats (12 Dec): marks on the open side chat's answers, in the colour of the level they open.
  useEffect(() => {
    for (let l = 2; l <= MAX_BRANCH_DEPTH; l++) clearMarks(`branch-marks-l${l}`);
    const box = sideBoxRef.current;
    if (!branch || !box || !open) {
      sideMarksRef.current = [];
      return;
    }
    const kids = open.branches.filter((b) => b.parentThreadId === branch.thread.id);
    const level = Math.min(branchTrail.length + 1, MAX_BRANCH_DEPTH);
    sideMarksRef.current = applyMarks(box, kids, `branch-marks-l${level}`);
    // Back up the trail: the words you went deeper from light up, where you left them.
    const from = cameFrom.current;
    if (from) {
      cameFrom.current = null;
      const mark = sideMarksRef.current.find((m) => m.branch.id === from);
      if (mark) {
        mark.range.startContainer.parentElement?.scrollIntoView({ block: "center" });
        flashRange(mark.range);
      }
    }
  }, [branch?.thread.id, branch?.messages, open?.branches, sideStreaming]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    for (let l = 2; l <= MAX_BRANCH_DEPTH; l++) clearMarks(`branch-marks-l${l}`);
  }, []);

  // Side chat polish (12 Dec): when a side chat opens, its quote lights up (the flying stem is gone).
  const stemFor = useRef<string | null>(null);
  useEffect(() => {
    const id = branch?.thread.id ?? null;
    if (!id || stemFor.current === id) {
      stemFor.current = id;
      return;
    }
    stemFor.current = id;
    if (cameFrom.current) return; // going back up: the words light up instead
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const quote = document.querySelector("aside.branch .b-quote");
      if (quote) flashQuote(quote);
    }));
  }, [branch?.thread.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const placeId = restoreTo.current;
    const back = placeId && document.getElementById(`msg-${placeId}`);
    restoreTo.current = null;
    if (placeId && !back && open) {
      // Where you were reading is folded: unfold it, then go there.
      reveal(open.conversation.id, placeId);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.getElementById(`msg-${placeId}`)?.scrollIntoView({ block: "start" });
        trackReading();
      }));
      return;
    }
    if (back) back.scrollIntoView({ block: "start" });
    else endRef.current?.scrollIntoView({ block: "end" });
    trackReading();
  }, [open?.messages.length, mainStreaming]); // eslint-disable-line react-hooks/exhaustive-deps

  // 8b and 8f: Ctrl+K searches, Ctrl+B folds the sidebar, from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "k") {
        e.preventDefault();
        setSearching(true);
      } else if (k === "b" && !phone) {
        e.preventDefault();
        showSidebar(sideHidden);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phone, sideHidden, showSidebar]);

  // Item 6: Esc closes the phone drawer.
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setDrawer(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawer]);

  // Highlight to ask (F2): watch the selection inside the main chat's answers.
  useEffect(() => {
    const onChange = () => {
      const inMain = msgsRef.current ? readHighlight(msgsRef.current) : null;
      if (inMain) return setPending(inMain);
      // Nested side chats (12 Dec): words in a side chat's answer (not offered at the deepest level: its answers are not highlightable).
      const box = sideBoxRef.current;
      const inSide = box ? readHighlight(box) : null;
      const sideId = box?.closest<HTMLElement>("aside.branch")?.dataset.threadId;
      setPending(inSide && sideId ? { ...inSide, threadId: sideId } : null);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  // Item 10: Esc closes the branch (but not while a dialog or the rename box has it).
  useEffect(() => {
    if (!branch) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]") || drawer) return;
      if (document.querySelector(".peek")) {
        setPeek(null); // Esc closes the peek first
        return;
      }
      // Nested side chats: Esc goes back up one level; from level 1, to the main chat.
      const up = branchTrailRef.current.at(-2);
      if (up) void goToLevel(up);
      else closeBranch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [branch, closeBranch, drawer]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fix 3: mark the text every branch came from.
  useEffect(() => {
    if (view !== "chat" || !msgsRef.current || !open) {
      marksRef.current = [];
      setMarks([]);
      clearMarks();
      return;
    }
    marksRef.current = applyMarks(msgsRef.current, open.branches);
    setMarks(marksRef.current);
  }, [open, view, mainStreaming, sideHidden, branch === null, phone, folded]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => clearMarks, []);

  // Main page E: the words each note is on get a dotted underline.
  useEffect(() => {
    if (!("highlights" in CSS)) return;
    const box = msgsRef.current;
    if (view !== "chat" || !box || !open || open.notes.length === 0) {
      CSS.highlights.delete("note-marks");
      return;
    }
    const ranges: Range[] = [];
    for (const n of open.notes) {
      if (n.kind !== "note") continue; // a brought-back note sits on words that are already marked
      const answer = box.querySelector<HTMLElement>(`[data-highlightable][data-message-id="${CSS.escape(n.messageId)}"]`);
      const range = answer && locate(answer, n.start, n.end, n.quote);
      if (range) ranges.push(range);
    }
    CSS.highlights.set("note-marks", new Highlight(...ranges));
  }, [open, view, mainStreaming, folded, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    if ("highlights" in CSS) CSS.highlights.delete("note-marks");
  }, []);

  // Main page E: is there room for notes on the left of the column?
  useEffect(() => {
    const box = msgsRef.current;
    const col = colRef.current;
    if (!box || !col) return;
    const measure = () => setNotesSide(col.getBoundingClientRect().left - box.getBoundingClientRect().left >= NOTE_ROOM);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [margin?.colX, view, page, largeText, open?.conversation.id, phone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fix 1: the "⋯" menu closes on a click outside it, or Esc.
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenu(false);
        menuRef.current?.querySelector<HTMLButtonElement>(".more-btn")?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  // 8a: remember where you are in this chat (and which branch is open).
  useEffect(() => {
    if (!open || open.messages.length === 0) return;
    const t = window.setTimeout(() => {
      setPlaces(savePlace({
        conversationId: open.conversation.id,
        messageId: readingId,
        branchId: branch?.thread.id ?? null,
        branchTitle: branch?.thread.title ?? null,
        at: Date.now(),
      }));
    }, 400);
    return () => window.clearTimeout(t);
  }, [open?.conversation.id, open?.messages.length, readingId, branch?.thread.id, branch?.thread.title]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 8d: the question at the top of the chat is where "you are here" points. */
  function trackReading() {
    const box = msgsRef.current;
    if (!box) return;
    const top = box.getBoundingClientRect().top + 90;
    let current: string | null = null;
    for (const h of box.querySelectorAll<HTMLElement>("h2.q")) {
      if (h.getBoundingClientRect().top <= top) current = h.closest("[id^=msg-]")?.id.slice(4) ?? current;
      else break;
    }
    if (!current) current = box.querySelector("h2.q")?.closest("[id^=msg-]")?.id.slice(4) ?? null;
    setReadingId((r) => (r === current ? r : current));
    // 1b: inside a long answer whose question has scrolled off the top, name that question.
    const edge = box.getBoundingClientRect().top;
    let sticky: { id: string; number: string; text: string } | null = null;
    for (const q of box.querySelectorAll<HTMLElement>("article.msg.user:not(.folded)")) {
      if (q.getBoundingClientRect().bottom > edge + 4) break;
      const answer = q.nextElementSibling as HTMLElement | null;
      if (answer?.classList.contains("assistant") && answer.getBoundingClientRect().bottom > edge + 90) {
        const num = q.querySelector(".q-num")?.lastChild?.textContent ?? "";
        sticky = { id: q.id.slice(4), number: num, text: q.querySelector(".q-text")?.textContent ?? "" };
      } else sticky = null;
    }
    setStickyQ((s) => (s?.id === sticky?.id ? s : sticky));
  }

  const fullOutline = useMemo(() => buildOutline(open?.messages ?? [], open?.branches ?? []), [open?.messages, open?.branches]);
  const outline = useMemo(() => visibleOutline(fullOutline), [fullOutline]);

  // Nested side chats (12 Dec): side chats inside each side chat, for the tree and the map.
  const nested = useMemo(() => childMap(open?.branches ?? []), [open?.branches]);

  const branchesByMessage = useMemo(() => {
    const map = new Map<string, Thread[]>();
    for (const b of open?.branches ?? []) {
      if (!b.anchor) continue;
      map.set(b.anchor.messageId, [...(map.get(b.anchor.messageId) ?? []), b]);
    }
    return map;
  }, [open?.branches]);

  /** Item 11: the question number a branch came from. */
  const branchFrom = useMemo(() => {
    const id = branchTrail[0]?.anchor?.messageId;
    return fullOutline.find((it) => it.answer?.id === id)?.number ?? null;
  }, [fullOutline, branchTrail]);

  /** Main page E: notes per answer; answers with a branch or a note keep their place (no "Answer again", no Edit). */
  const notesByMessage = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const n of open?.notes ?? []) if (n.kind === "note") map.set(n.messageId, [...(map.get(n.messageId) ?? []), n]);
    return map;
  }, [open?.notes]);
  /** Bring back (12 Dec): what side chats taught, under the answer each started from. */
  const broughtByMessage = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const n of open?.notes ?? []) if (n.kind === "brought") map.set(n.messageId, [...(map.get(n.messageId) ?? []), n]);
    return map;
  }, [open?.notes]);
  const broughtIds = useMemo(() => new Set((open?.notes ?? []).flatMap((n) => (n.kind === "brought" && n.branchThreadId ? [n.branchThreadId] : []))), [open?.notes]);
  const kept = useMemo(() => new Set([...branchesByMessage.keys(), ...notesByMessage.keys(), ...broughtByMessage.keys()]), [branchesByMessage, notesByMessage, broughtByMessage]);
  const openThread = (id: string) => {
    const t = open?.branches.find((b) => b.id === id);
    return t ? () => void openBranch(t) : undefined;
  };
  /** What Claude saw (12 Dec): names for the panel. */
  const saw = open ? {
    mainMessages: open.messages,
    threadName: (id: string) => {
      const t = open.branches.find((b) => b.id === id);
      return t ? branchName(t) : "Main chat";
    },
    notes: open.notes,
    onGoTo: (messageId: string) => {
      if (open.messages.some((m) => m.id === messageId)) revealIfFolded(open.conversation.id, messageId);
      window.setTimeout(() => document.getElementById(`msg-${messageId}`)?.scrollIntoView({ block: "start", behavior: "smooth" }), 60);
    },
  } : undefined;
  async function bringBack(thread: Thread, body: string) {
    const { note } = await api.bringBack(thread.id, body);
    setOpen((o) => (o && o.conversation.id === thread.conversationId
      ? { ...o, notes: [...o.notes.filter((n) => !(n.kind === "brought" && n.branchThreadId === thread.id)), note] }
      : o));
  }

  /** Fix 3: a new selection that overlaps a branch's highlight offers that branch. */
  const existingForPending = useMemo(() => {
    if (!pending) return null;
    return (open?.branches ?? []).find((b) => {
      const a = b.anchor;
      return a && a.messageId === pending.messageId && pending.start < a.end && a.start < pending.end;
    }) ?? null;
  }, [pending, open?.branches]);

  /** Refine 2: after you move on from the chat the app opened with, the resume card becomes one quiet line. */
  const firstOpen = useRef<string | undefined>(undefined);
  const [movedOn, setMovedOn] = useState(false);
  useEffect(() => {
    const id = open?.conversation.id;
    if (!id) return;
    if (firstOpen.current === undefined) firstOpen.current = id;
    else if (id !== firstOpen.current) setMovedOn(true);
  }, [open?.conversation.id]);

  /** 8a: the most recent place you left, other than what is on screen now. */
  const resume = useMemo(() => {
    const list = Object.values(places).sort((a, b) => b.at - a.at);
    for (const place of list) {
      const conversation = conversations.find((c) => c.id === place.conversationId);
      if (!conversation) continue;
      const onScreen = place.conversationId === open?.conversation.id && (!place.branchId || place.branchId === branch?.thread.id);
      if (!onScreen) return { place, conversation };
    }
    return null;
  }, [places, conversations, open?.conversation.id, branch?.thread.id]);

  async function resumeReading() {
    if (!resume) return;
    const { place } = resume;
    if (place.conversationId !== open?.conversation.id) await openConversation(place.conversationId);
    else if (place.messageId) jumpTo(place.messageId);
    if (place.branchId) {
      const seq = ++branchSeq.current;
      const detail = await api.getThread(place.branchId).catch(() => null);
      if (detail && seq === branchSeq.current) showBranch(detail);
    }
    setDrawer(false);
  }

  /** Step 5 (F6): open a branch from the revision page; that counts as revising it. */
  async function openFromRevision(item: RevisionItem, quiz = false) {
    setQuizFor(quiz ? item.thread.id : null);
    setPage("chat");
    setView("chat");
    if (item.conversationId !== open?.conversation.id) await openConversation(item.conversationId);
    const seq = ++branchSeq.current;
    const [detail, revised] = await Promise.all([
      api.getThread(item.thread.id).catch(() => null),
      api.markRevised(item.thread.id).catch(() => null),
    ]);
    if (detail && seq === branchSeq.current) showBranch({ ...detail, thread: revised?.thread ?? detail.thread });
    if (revised) replaceBranchThread(revised.thread);
    refreshRevision();
  }

  function changedOnRevision(threadId: string, change: { keyPoints?: KeyPoints; thread?: Thread }) {
    setRevision((items) => items?.map((i) => (i.thread.id === threadId
      ? { ...i, ...(change.thread ? { thread: change.thread } : {}), ...(change.keyPoints ? { keyPoints: change.keyPoints } : {}) }
      : i)) ?? null);
    if (change.thread) replaceBranchThread(change.thread);
    const kp = change.keyPoints;
    if (kp) setBranch((b) => (b && b.thread.id === threadId ? { ...b, keyPoints: kp } : b));
  }

  /** 8b: open what search found. */
  async function pickHit(hit: SearchHit) {
    setSearching(false);
    setPage("chat");
    if (hit.conversationId !== open?.conversation.id) await openConversation(hit.conversationId);
    if (hit.messageId) jumpTo(hit.messageId);
    if (hit.threadId) {
      const seq = ++branchSeq.current;
      const detail = await api.getThread(hit.threadId).catch(() => null);
      if (detail && seq === branchSeq.current) showBranch(detail);
    }
  }

  async function togglePin(c: Conversation) {
    listSeq.current += 1; // a list already on its way predates this change
    const { conversation } = await api.updateConversation(c.id, { pinned: !c.pinned });
    setConversations((list) => list.map((x) => (x.id === conversation.id ? conversation : x)));
    void refreshList();
  }

  async function setEmoji(c: Conversation, emoji: string) {
    listSeq.current += 1;
    const { conversation } = await api.updateConversation(c.id, { emoji });
    setConversations((list) => list.map((x) => (x.id === conversation.id ? conversation : x)));
    void refreshList();
    setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
  }

  /** Item 3: from the outline to a section of a long answer. */
  function jumpToSection(answerId: string, index: number) {
    setView("chat");
    setDrawer(false);
    if (open) revealIfFolded(open.conversation.id, answerId);
    requestAnimationFrame(() => {
      const heads = document.querySelectorAll<HTMLElement>(`#msg-${CSS.escape(answerId)} .answer :is(h1, h2, h3, h4)`);
      const el = heads[index];
      if (!el) return;
      el.scrollIntoView({ block: "start" });
      flashElement(el);
    });
  }

  /**
   * Starts a new chat. While it is being created, a Send waits for it
   * instead of creating a second chat (a quick New chat then Send made two).
   */
  function startChat(chatSetup?: Setup): Promise<Open> {
    if (creatingRef.current) return creatingRef.current;
    const seq = ++navSeq.current;
    setLoadError(null);
    closeBranch();
    setPending(null);
    setRenaming(null);
    setView("chat");
    const body = chatSetup
      ? { personaId: chatSetup.personaId, useBackground: chatSetup.useBackground, ...(chatSetup.goal.trim() ? { goal: chatSetup.goal.trim() } : {}) }
      : undefined;
    const p = api.createConversation(body).then((created) => {
      const fresh: Open = { ...created, messages: [], branches: [], usage: [], notes: [] };
      if (seq === navSeq.current) {
        setOpen(fresh);
        localStorage.setItem(LAST_CHAT, created.conversation.id);
      }
      return fresh;
    }).finally(() => {
      creatingRef.current = null;
    });
    creatingRef.current = p;
    return p;
  }

  async function newChat() {
    setDrawer(false);
    setPage("chat");
    await startChat();
    await refreshList();
  }

  /**
   * Phase 1a slice 4 (16 Dec): Teach me this topic. A new chat linked to the topic opens, and its first question is
   * asked straight away; the answer comes from the topic's pages.
   */
  async function teachTopic(topicId: string) {
    const seq = ++navSeq.current;
    setLoadError(null);
    closeBranch();
    setPending(null);
    setRenaming(null);
    setDrawer(false);
    try {
      const created = await api.teachTopic(topicId);
      if (seq !== navSeq.current) return;
      const fresh: Open = { conversation: created.conversation, mainThread: created.mainThread, messages: [], branches: [], usage: [], notes: [] };
      setOpen(fresh);
      localStorage.setItem(LAST_CHAT, created.conversation.id);
      setView("chat");
      setPage("chat");
      await refreshList();
      await sendMain({ content: created.question }, fresh);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Long chats (13 Dec): after an answer, the running note may be updated in the background. Ask for it, and
   * again every 2 seconds while the server is still updating it (up to about half a minute).
   */
  function watchNote(tid: string, tries = 0) {
    api.runningNote(tid).then(({ runningNote, folding }) => {
      if (runningNote) setNoteOf(tid, runningNote);
      if (folding && tries < 15) window.setTimeout(() => watchNote(tid, tries + 1), 2000);
    }).catch(() => undefined);
  }
  function setNoteOf(tid: string, runningNote: RunningNote) {
    setOpen((o) => (o && o.mainThread.id === tid ? { ...o, runningNote } : o));
    setBranch((b) => (b && b.thread.id === tid ? { ...b, runningNote } : b));
  }

  /** given: a chat that was just made here (Teach me this topic), which `open` doesn't hold yet. */
  // Phase 1a slice 5: in a topic's chat, Check yourself answers count towards the topic being checked.
  const checkTopicId = open?.conversation.topicId ?? null;
  const checkTopic = useMemo(
    () => (checkTopicId ? (right: boolean) => void api.checkTopic(checkTopicId, right).catch(() => undefined) : null),
    [checkTopicId],
  );

  async function sendMain(body: SendMessageBody | CheckAnswerBody, given?: Open) {
    let target = given ?? (creatingRef.current ? await creatingRef.current : open ?? (await startChat(setup)));
    if (target.messages.length === 0 && "content" in body) target = await applySetup(target);
    const tid = target.mainThread.id;
    const mine = (o: Open | null) => o !== null && o.mainThread.id === tid;
    await streams.run(tid, body, {
      onUser: (m) => setOpen((o) => (o && mine(o) ? { ...o, messages: withMessage(o.messages, m) } : o)),
      onAnswer: (m, conversation) => {
        setOpen((o) =>
          o && mine(o)
            ? { ...o, conversation: conversation ?? o.conversation, messages: withMessage(o.messages, m), usage: addUsage(o.usage, m) }
            : o,
        );
        if (conversation && m.status === "complete") void nameIfNeeded(conversation).then(() => refreshList());
        if (m.status === "complete") watchNote(tid);
      },
      // Answer check (19 Dec): the same answer with its check; its Haiku tokens join the chat's cost.
      onCheck: (m) => {
        const used = m.contextInfo?.answerCheck?.usage;
        setOpen((o) =>
          o && mine(o)
            ? { ...o, messages: withMessage(o.messages, m), usage: used ? addUsage(o.usage, used) : o.usage }
            : o,
        );
      },
    });
    await refreshList();
    refreshActivity();
  }

  /** Web search (13 Dec): the chat's switch. Side chats follow it. */
  async function toggleSearch() {
    if (!open) return;
    const id = open.conversation.id;
    const next = !open.conversation.webSearch;
    try {
      const { conversation } = await api.updateConversation(id, { webSearch: next });
      setOpen((o) => (o && o.conversation.id === id ? { ...o, conversation } : o));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Personas: what you picked on the setup line is saved on the chat before its first question. */
  async function applySetup(target: Open): Promise<Open> {
    if (sameSetup(setup, setupOf(target.conversation))) return target;
    try {
      const { conversation } = await api.updateConversation(target.conversation.id, {
        personaId: setup.personaId, goal: setup.goal.trim(), useBackground: setup.useBackground,
      });
      setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
      setProfile((pr) => pr && { ...pr, lastPersonaId: conversation.personaId });
      return { ...target, conversation };
    } catch {
      return target;
    }
  }

  async function savePersona(body: PersonaBody) {
    const form = personaForm;
    if (!form) return;
    const { persona } = form.persona ? await api.editPersona(form.persona.id, body) : await api.addPersona(body);
    setProfile((pr) => pr && {
      ...pr,
      personas: form.persona ? pr.personas.map((x) => (x.id === persona.id ? persona : x)) : [...pr.personas, persona],
    });
    if (!form.persona && form.from === "setup") setSetup((s) => ({ ...s, personaId: persona.id }));
    if (!form.persona && form.from === "answer-as") setAnswerAsPick(persona.id);
    setPersonaForm(null);
  }

  async function removePersona(persona: Persona) {
    await api.deletePersona(persona.id);
    setProfile((pr) => pr && {
      ...pr,
      personas: pr.personas.filter((x) => x.id !== persona.id),
      lastPersonaId: pr.lastPersonaId === persona.id ? DEFAULT_PERSONA_ID : pr.lastPersonaId,
    });
    setSetup((s) => (s.personaId === persona.id ? { ...s, personaId: DEFAULT_PERSONA_ID } : s));
    // Chats that used it now use the default persona (the server changed them too).
    setOpen((o) => (o && o.conversation.personaId === persona.id
      ? { ...o, conversation: { ...o.conversation, personaId: DEFAULT_PERSONA_ID } }
      : o));
  }

  async function saveBackground(text: string) {
    await api.setBackground(text);
    setProfile((pr) => pr && { ...pr, background: text });
    if (text) skipAbout();
  }

  function skipAbout() {
    localStorage.setItem(ABOUT_ASKED, "1");
    setAboutAsked(true);
  }

  async function openAbout() {
    setDrawer(false);
    if (!profile) {
      const loaded = await api.profile().catch(() => null);
      if (!loaded) return;
      setProfile(loaded);
    }
    setAboutOpen(true);
  }

  /** Topics dashboard (13 Dec): every topic in use, chats' and side chats', most used first. */
  const topicNames = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of conversations) if (c.topic) n.set(c.topic, (n.get(c.topic) ?? 0) + 1);
    for (const i of revision ?? []) if (i.thread.topic) n.set(i.thread.topic, (n.get(i.thread.topic) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  }, [conversations, revision]);

  function putConversation(conversation: Conversation) {
    listSeq.current += 1;
    setConversations((list) => list.map((x) => (x.id === conversation.id ? conversation : x)));
    setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
  }

  async function setChatTopic(c: Conversation, topic: string) {
    const { conversation } = await api.updateConversation(c.id, { topic });
    putConversation(conversation);
  }

  async function renameTopic(from: string, to: string) {
    const r = await api.renameTopic(from, to);
    listSeq.current += 1;
    setConversations(r.conversations);
    const mine = open ? r.conversations.find((c) => c.id === open.conversation.id) : undefined;
    if (mine) putConversation(mine);
    refreshRevision();
  }

  async function suggestTopics() {
    const r = await api.suggestTopics();
    listSeq.current += 1;
    setConversations(r.conversations);
    return { named: r.named, failed: r.failed };
  }

  /** "⋯ → Answer as…": for the next answers in this chat. */
  async function saveAnswerAs(next: Setup) {
    if (!open) return;
    const { conversation } = await api.updateConversation(open.conversation.id, {
      personaId: next.personaId, goal: next.goal.trim(), useBackground: next.useBackground,
    });
    setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
    setProfile((pr) => pr && { ...pr, lastPersonaId: conversation.personaId });
    setAnswerAs(false);
    setAnswerAsPick(null);
  }

  /** Main page A and D: ask the last question again (changed first, for an edit). Its answer is replaced. */
  /** Answer again (13 Dec): show another version of an answer; reload where it lives (its question can change too). */
  async function showVersion(answer: Message, n: number) {
    if (!open) return;
    await api.showVersion(answer.id, n).catch(() => null);
    // 13 Dec: the open side chat reloads too, so its "Started on version …" line stays right.
    await reloadWhere(answer.threadId);
  }

  /** 13 Dec: delete one version; the newest left shows if it was the shown one. */
  async function deleteVersion(answer: Message, n: number) {
    try {
      await api.deleteVersion(answer.id, n);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
    await reloadWhere(answer.threadId);
  }

  /** Reload the main chat or the open side chat after a version changed; the open side chat's version line too. */
  async function reloadWhere(threadId: string) {
    if (!open) return;
    const chatId = open.conversation.id;
    if (threadId === open.mainThread.id) {
      const detail = await api.getConversation(chatId).catch(() => null);
      if (detail) setOpen((o) => (o && o.conversation.id === chatId ? { ...o, messages: detail.messages, usage: detail.usage, notes: detail.notes } : o));
    }
    const tid = branch?.thread.id;
    if (tid) await reloadBranch(tid);
  }

  /** 13 Dec: "Show version N": the answer this side chat came from goes back to the version it started on. */
  async function showSourceVersion(s: SourceVersion) {
    await api.showVersion(s.messageId, s.started).catch(() => null);
    await reloadWhere(s.threadId);
  }

  async function reloadBranch(tid: string) {
    const detail = await api.getThread(tid).catch(() => null);
    if (detail) setBranch((b) => (b && b.thread.id === tid ? { ...b, thread: detail.thread, messages: detail.messages, source: detail.source ?? null } : b));
    if (open) {
      const chatId = open.conversation.id;
      const usage = await api.getConversation(chatId).then((d) => d.usage).catch(() => null);
      if (usage) setOpen((o) => (o && o.conversation.id === chatId ? { ...o, usage } : o));
    }
  }

  /** Answer again in a side chat (13 Dec). */
  async function redoBranch(question: Message, content?: string, how?: RedoHow, better?: boolean) {
    if (!branch) return;
    const tid = branch.thread.id;
    const at = branch.messages.findIndex((m) => m.id === question.id);
    if (at < 0) return;
    setBranch((b) => (b && b.thread.id === tid ? { ...b, messages: b.messages.slice(0, at + 1) } : b));
    await sendBranchTo(tid, { redoMessageId: question.id, ...(content !== undefined && content !== question.content ? { content } : {}), ...(how ? { how } : {}), ...(better ? { better } : {}) });
    await reloadBranch(tid);
  }

  async function redoMain(question: Message, content?: string, how?: RedoHow, better?: boolean) {
    if (!open) return;
    const chatId = open.conversation.id;
    const at = open.messages.findIndex((m) => m.id === question.id);
    if (at < 0) return;
    setOpen((o) => (o && o.conversation.id === chatId ? { ...o, messages: o.messages.slice(0, at + 1) } : o));
    await sendMain({ redoMessageId: question.id, ...(content !== undefined && content !== question.content ? { content } : {}), ...(how ? { how } : {}), ...(better ? { better } : {}) });
    // If the server said no (say a branch was just made on it), the old answer comes back from here.
    const detail = await api.getConversation(chatId).catch(() => null);
    if (detail) setOpen((o) => (o && o.conversation.id === chatId ? { ...o, messages: detail.messages, usage: detail.usage, notes: detail.notes } : o));
  }

  function replaceBranchThread(t: Thread) {
    // A thread back from a rename or a topic has no question count: the one we have stays.
    const keep = (old: Thread) => (t.questionCount === undefined && old.questionCount !== undefined ? { ...t, questionCount: old.questionCount } : t);
    setOpen((o) => (o ? { ...o, branches: o.branches.map((b) => (b.id === t.id ? keep(b) : b)) } : o));
    setBranch((b) => (b && b.thread.id === t.id ? { ...b, thread: keep(b.thread) } : b));
  }

  async function sendBranch(body: SendMessageBody) {
    if (branch) await sendBranchTo(branch.thread.id, body);
  }

  async function sendBranchTo(tid: string, body: SendMessageBody) {
    await streams.run(tid, body, {
      onUser: (m, t) => {
        setBranch((b) => (b && b.thread.id === tid ? { ...b, thread: t, messages: withMessage(b.messages, m) } : b));
        replaceBranchThread(t);
      },
      onAnswer: (m) => {
        setBranch((b) => (b && b.thread.id === tid ? { ...b, messages: withMessage(b.messages, m) } : b));
        if (m.status === "complete") watchNote(tid);
        setOpen((o) => (o && o.branches.some((t) => t.id === tid) ? { ...o, usage: addUsage(o.usage, m) } : o));
      },
      onCheck: (m) => {
        const used = m.contextInfo?.answerCheck?.usage;
        setBranch((b) => (b && b.thread.id === tid ? { ...b, messages: withMessage(b.messages, m) } : b));
        if (used) setOpen((o) => (o && o.branches.some((t) => t.id === tid) ? { ...o, usage: addUsage(o.usage, used) } : o));
      },
    });
    await refreshList();
    refreshActivity();
    refreshRevision();
  }

  /** Item 10: on a laptop-size window a branch takes the sidebar's room while it is open. */
  function showBranch(b: OpenBranch) {
    setBranch(b);
    revealIfFolded(b.thread.conversationId, b.thread.anchor?.messageId);
    if (!sideHidden && !phone && window.innerWidth < ROOMY) {
      autoHidden.current = true;
      setSideHidden(true);
    }
  }

  async function askAboutHighlight(quick?: (quote: string) => string) {
    if (!pending) return;
    const { messageId, start, end, quote, threadId } = pending;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    closeTip();
    await startBranch({ messageId, start, end, quote }, quick, threadId);
  }

  /** Main page C: the tip is shown until you close it or make your first branch. */
  function closeTip() {
    localStorage.setItem(TIP_DONE, "1");
    setTipDone(true);
  }

  /** Main page E: start a note on the selected words. */
  function startNote() {
    if (!pending) return;
    setNoteDraft(pending);
    setPending(null);
  }

  async function saveNote(body: string) {
    if (!noteDraft || !open) return;
    const chatId = open.conversation.id;
    const { note } = await api.addNote(noteDraft.messageId, { start: noteDraft.start, end: noteDraft.end, quote: noteDraft.quote, body });
    setOpen((o) => (o && o.conversation.id === chatId ? { ...o, notes: [...o.notes, note] } : o));
    setNoteDraft(null);
    window.getSelection()?.removeAllRanges();
    refreshRevision();
  }

  async function editNote(n: Note, body: string) {
    const { note } = await api.editNote(n.id, body);
    setOpen((o) => (o ? { ...o, notes: o.notes.map((x) => (x.id === note.id ? note : x)) } : o));
    refreshRevision();
  }

  async function deleteNote(n: Note) {
    await api.deleteNote(n.id);
    setOpen((o) => (o ? { ...o, notes: o.notes.filter((x) => x.id !== n.id) } : o));
    refreshRevision();
  }

  /** Main page E: the words a note is on light up for a moment. */
  function showNote(n: Note) {
    const answer = msgsRef.current?.querySelector<HTMLElement>(`[data-highlightable][data-message-id="${CSS.escape(n.messageId)}"]`);
    const range = answer && locate(answer, n.start, n.end, n.quote);
    if (range) flashRange(range);
  }

  /** Main page E: from the Revision page to the note's answer. */
  async function openNote(n: NoteItem) {
    setPage("chat");
    setView("chat");
    if (n.conversationId !== open?.conversation.id) {
      await openConversation(n.conversationId);
      reveal(n.conversationId, n.messageId);
    } else revealIfFolded(n.conversationId, n.messageId);
    // Two frames: the chat (and an answer that was folded) is drawn first.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById(`msg-${n.messageId}`);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      flashElement(el);
    }));
  }

  /** 2a/2b: a new branch on the same words as another. */
  function askAnother(t: Thread) {
    if (t.anchor) void startBranch(t.anchor, undefined, t.parentThreadId ?? undefined);
  }

  /** `parentId`: the side chat the words are in (nested side chats, 12 Dec); absent: the main chat. */
  async function startBranch(anchor: Anchor, quick?: (quote: string) => string, parentId?: string) {
    if (!open) return;
    const { quote } = anchor;
    const seq = ++branchSeq.current;
    setActionError(null);
    try {
      const { thread } = await api.createBranch(parentId ?? open.mainThread.id, anchor);
      setOpen((o) => (o && o.conversation.id === thread.conversationId ? { ...o, branches: [...o.branches, thread] } : o));
      if (seq === branchSeq.current) {
        showBranch({ thread, messages: [], keyPoints: null });
        if (quick) void sendBranchTo(thread.id, { content: quick(quote) });
      }
      refreshRevision();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  async function openBranch(t: Thread) {
    const seq = ++branchSeq.current;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    const detail = await api.getThread(t.id);
    if (seq === branchSeq.current) showBranch(detail);
  }

  /** Nested side chats: go to a side chat up the trail (its words you went deeper from light up), or (null) to the main chat. */
  async function goToLevel(t: Thread | null) {
    if (!t) return closeBranch();
    const child = branchTrailRef.current.find((x) => x.parentThreadId === t.id);
    cameFrom.current = child?.id ?? null;
    await openBranch(t);
  }

  /** Nested side chats: a click on a mark in a side chat opens the side chat made from those words. */
  function onSideClick(e: MouseEvent<HTMLDivElement>) {
    if (!window.getSelection()?.isCollapsed) return;
    const hit = markAt(sideMarksRef.current, e.clientX, e.clientY);
    if (hit) void openBranch(hit.branch);
  }

  async function renameBranch(title: string) {
    if (!branch) return;
    const { thread } = await api.renameThread(branch.thread.id, title);
    replaceBranchThread(thread);
  }

  async function saveChatName(e: FormEvent) {
    e.preventDefault();
    const title = renaming?.trim();
    if (!open || !title) return;
    try {
      const { conversation } = await api.renameConversation(open.conversation.id, title);
      setOpen((o) => (o && o.conversation.id === conversation.id ? { ...o, conversation } : o));
      setRenaming(null);
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  function flashElement(el: HTMLElement) {
    el.classList.remove("flash");
    void el.offsetWidth; // restart the animation
    el.classList.add("flash");
  }

  /** From the tree or the map: show that question in the chat. */
  function jumpTo(messageId: string) {
    setView("chat");
    setDrawer(false);
    setPage("chat");
    if (open) revealIfFolded(open.conversation.id, messageId);
    requestAnimationFrame(() => {
      const el = document.getElementById(`msg-${messageId}`);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      flashElement(el);
      trackReading();
    });
  }

  /** Item 11: from a branch back to the words it came from; they light up for a moment. */
  function showBranchSource() {
    const root = branchTrail[0];
    if (!branch || !root) return;
    const id = root.id;
    setView("chat");
    window.setTimeout(() => {
      const mark = marksRef.current.find((m) => m.branch.id === id);
      if (mark) {
        mark.range.startContainer.parentElement?.scrollIntoView({ block: "center" });
        flashRange(mark.range);
      } else if (root.anchor) {
        jumpTo(root.anchor.messageId);
      }
    }, 60);
  }

  function onMsgsClick(e: MouseEvent<HTMLDivElement>) {
    if (!window.getSelection()?.isCollapsed) return; // the learner is selecting, not clicking a mark
    const hit = markAt(marksRef.current, e.clientX, e.clientY);
    if (!hit) return;
    // A: words with one branch open it; words with several show the peek, so you can choose.
    const key = groupKey(hit.branch);
    const same = marksRef.current.filter((m) => groupKey(m.branch) === key);
    if (same.length > 1) setPeek({ key, pinned: true });
    else void openBranch(hit.branch);
  }

  function onMsgsMove(e: MouseEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest(".margin-notes")) return; // the notes handle their own hover
    const hit = marksRef.current.length ? markAt(marksRef.current, e.clientX, e.clientY) : null;
    const title = hit ? hit.branch.title : null;
    if (title !== markHover) setMarkHover(title);
    const key = hit ? groupKey(hit.branch) : null;
    if (key !== hoverKey) setHoverKey(key);
  }

  const mainError = loadError ?? actionError ?? streams.errorOf(open?.mainThread.id);
  // Fix 3 (11 Dec): the same count as the numbers and the side list.
  const questions = questionIds.length;
  const branchCount = open?.branches.length ?? 0;
  /** Main page B: this chat's tokens and rough cost. */
  const chatCost = open ? usageText(open.usage) : null;
  const empty = !open || open.messages.length === 0;
  const shellClass = [
    "shell", sideHidden && !phone && "no-side", branch && (marginOn ? "margin-branch" : "with-branch"), drawer && "drawer-open",
  ].filter(Boolean).join(" ");
  const status = (
    <p
      role="status"
      className={`status ${health.kind}`}
      title={health.kind === "ok" ? `Server ok: ${health.health.provider} provider${health.health.model ? `, ${health.health.model}` : ""}` : undefined}
    >
      <span className="dot" aria-hidden="true" />
      {health.kind === "checking" && "Connecting…"}
      {health.kind === "ok" && modelName(health.health)}
      {health.kind === "down" && "Can't reach the server. Is pnpm dev running?"}
    </p>
  );
  const week = studyWeek(askedAt);

  /** E: study cards. On a phone it sits on the title's second line, so the chat name keeps its room. */
  const cardsButton = open && questions > 0 ? (
    <button
      type="button"
      className="cards-btn"
      data-tip="See this chat as study cards: copy, download, print"
      data-tip-end=""
      onClick={() => setCards({ kind: "chat", conversation: open.conversation, messages: open.messages, branches: open.branches })}
    >
      <span className="cards-ic" aria-hidden="true" />
      Study cards
    </button>
  ) : null;

  return (
    <div
      className={shellClass}
      style={phone ? undefined : ({ "--side-w": `${sideW}px`, ...(branchW ? { "--branch-w": `${branchW}px` } : {}) } as CSSProperties)}
    >
      {(phone ? drawer : !sideHidden) && (
        <Sidebar
          conversations={conversations}
          openId={open?.conversation.id ?? null}
          outline={outline}
          nested={nested}
          broughtIds={broughtIds}
          onMap={() => setView("map")}
          openBranchId={branch?.thread.id ?? null}
          readingId={readingId}
          resume={resume}
          resumeCompact={movedOn}
          week={week}
          status={status}
          onNewChat={() => void newChat()}
          onSearch={() => setSearching(true)}
          onFold={() => (phone ? setDrawer(false) : showSidebar(false))}
          onOpen={(id) => {
            setDrawer(false); // only when you pick a chat: the start-up open must not close a drawer you just opened
            setPage("chat");
            void openConversation(id);
          }}
          revision={{
            on: page === "revision",
            withPoints: (revision ?? []).filter((i) => i.keyPoints).length,
            branches: (revision ?? []).length,
            due: (revision ?? []).filter((i) => isDue(i)).length,
          }}
          onRevision={() => {
            setDrawer(false);
            setPage("revision");
            refreshRevision();
          }}
          topics={{ on: page === "topics", names: topicNames }}
          onTopics={() => {
            setDrawer(false);
            setPage("topics");
            refreshRevision();
          }}
          onSetTopic={(c, topic) => void setChatTopic(c, topic)}
          booksOn={page === "books"}
          onBooks={() => {
            setDrawer(false);
            setPage("books");
          }}
          onAbout={() => void openAbout()}
          onResume={() => void resumeReading()}
          onJump={jumpTo}
          onSection={jumpToSection}
          onOpenBranch={(t) => {
            setDrawer(false);
            void openBranch(t);
          }}
          onPin={(c) => void togglePin(c)}
          onEmoji={(c, e) => void setEmoji(c, e)}
          width={phone ? null : sideW}
          onWidth={(w, done) => {
            setSideW(w);
            if (done) localStorage.setItem(SIDE_WIDTH, String(w));
          }}
        />
      )}
      {phone && drawer && <div className="drawer-shade" aria-hidden="true" onClick={() => setDrawer(false)} />}
      {!phone && sideHidden && (
        <Rail
          conversations={conversations}
          openId={open?.conversation.id ?? null}
          onUnfold={() => showSidebar(true)}
          onNewChat={() => void newChat()}
          onSearch={() => setSearching(true)}
          onOpen={(id) => {
            setPage("chat");
            void openConversation(id);
          }}
          revisionOn={page === "revision"}
          onRevision={() => {
            setPage("revision");
            refreshRevision();
          }}
          topicsOn={page === "topics"}
          onTopics={() => {
            setPage("topics");
            refreshRevision();
          }}
          booksOn={page === "books"}
          onBooks={() => setPage("books")}
        />
      )}

      <TopicCheck.Provider value={checkTopic}>
      <main className="main" style={margin ? ({ "--col-x": `${margin.colX}px` } as CSSProperties) : undefined}>
        {page === "books" ? (
          <>
            {phone && (
              <header className="head">
                <button type="button" className="icon menu" aria-label="Show sidebar" title="Chats" onClick={() => setDrawer(true)}>
                  <Icon name="menu" />
                </button>
              </header>
            )}
            <LibraryPage onTeach={(topicId) => void teachTopic(topicId)} />
          </>
        ) : page === "topics" ? (
          <>
            {phone && (
              <header className="head">
                <button type="button" className="icon menu" aria-label="Show sidebar" title="Chats" onClick={() => setDrawer(true)}>
                  <Icon name="menu" />
                </button>
              </header>
            )}
            <TopicsPage
              conversations={conversations}
              items={revision}
              model={health.kind === "ok" ? health.health.model : null}
              onOpenChat={(id) => {
                setPage("chat");
                void openConversation(id);
              }}
              onOpenSide={(i) => void openFromRevision(i)}
              onRename={renameTopic}
              onSuggest={suggestTopics}
              onRevise={(name) => {
                setPage("revision");
                refreshRevision();
                window.setTimeout(() => document.querySelector(`section.rev-group[aria-label="${CSS.escape(name)}"]`)?.scrollIntoView({ block: "start" }), 150);
              }}
              onCards={(name, items) => setCards({ kind: "topic", name, items })}
              onOpenBooks={() => setPage("books")}
            />
          </>
        ) : page === "revision" ? (
          <>
            {phone && (
              <header className="head">
                <button type="button" className="icon menu" aria-label="Show sidebar" title="Chats" onClick={() => setDrawer(true)}>
                  <Icon name="menu" />
                </button>
              </header>
            )}
            <RevisionPage items={revision} notes={revNotes} onOpenNote={(n) => void openNote(n)}
              onOpen={(i, quiz) => void openFromRevision(i, quiz)} onChanged={changedOnRevision}
              onCards={(name, items) => setCards({ kind: "topic", name, items })} />
          </>
        ) : (
        <>
        <header className="head">
          {phone && (
            <button type="button" className="icon menu" aria-label="Show sidebar" title="Chats" onClick={() => setDrawer(true)}>
              <Icon name="menu" />
            </button>
          )}
          <div className="head-title">
            {renaming !== null ? (
              <form className="rename" onSubmit={(e) => void saveChatName(e)}>
                <input
                  aria-label="Chat title"
                  value={renaming}
                  maxLength={120}
                  autoFocus
                  onChange={(e) => setRenaming(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(null);
                    }
                  }}
                />
                <button type="submit">Save</button>
              </form>
            ) : (
              <>
                {open?.conversation.emoji && <span className="h-emo" aria-hidden="true">{open.conversation.emoji}</span>}
                <h1 title={open?.conversation.title}>{open?.conversation.title ?? "Study tree"}</h1>
                {open && (
                  <button type="button" className="icon" aria-label="Rename chat" title="Rename chat" onClick={() => setRenaming(open.conversation.title)}>
                    <Icon name="pencil" />
                  </button>
                )}
                {open && questions > 0 && (
                  <span className="head-meta">
                    {questions} {questions === 1 ? "question" : "questions"}, {branchCount}{" "}
                    {branchCount === 1 ? "branch" : "branches"}
                  </span>
                )}
                {open && !empty && (() => {
                  const who = personaOf(personas, open.conversation.personaId);
                  return (
                    <button
                      type="button"
                      className="head-persona"
                      aria-label={`Answer as: ${who.name}. Change`}
                      data-tip="An AI persona: Claude answers in this role. It is not a person. Click to change."
                      onClick={() => setAnswerAs(true)}
                    >
                      <span className="ai-tag" aria-hidden="true">AI</span>
                      <span aria-hidden="true">{who.emoji}</span> <span className="hp-name">{who.name}</span>
                    </button>
                  );
                })()}
                {open && open.conversation.subjectId && (
                  <BookChatTag
                    subjectId={open.conversation.subjectId}
                    topicId={open.conversation.topicId}
                    busy={mainStreaming !== null}
                    onExam={(title) => void sendMain({ content: `Exam practice: ${title}`, exam: true })}
                    onCheckAnswer={(question, answer) => void sendMain({ myAnswer: { question, answer } })}
                  />
                )}
                {open && !open.conversation.subjectId && (
                  <button
                    type="button"
                    className={`head-search${open.conversation.webSearch ? " on" : ""}`}
                    aria-pressed={open.conversation.webSearch}
                    aria-label={`Web search${open.conversation.webSearch ? ": on" : ""}`}
                    data-tip={open.conversation.webSearch
                      ? "Claude may search the web in this chat (up to 3 searches an answer, about 1 cent each). About you is not sent while this is on. Click to turn off."
                      : "Let Claude search the web in this chat, for recent things: new tools, prices, versions, news. Off by default."}
                    onClick={() => void toggleSearch()}
                  >
                    <Icon name="globe" /><span className="hs-label">Web search{open.conversation.webSearch ? ": on" : ""}</span>
                  </button>
                )}
                {open && chatCost && (
                  <span className="head-cost" data-tip={usageDetail(open.usage)}><Icon name="coins" />{chatCost}</span>
                )}
              </>
            )}
          </div>
          <div className="head-tools">
            {!phone && (
              <button
                type="button"
                className="text-size wide-only"
                aria-pressed={largeText}
                data-tip={largeText ? "Normal text size" : "Larger text"}
                data-tip-end=""
                onClick={() => setLargeText((l) => !l)}
              >
                <span aria-hidden="true">A<span>A</span></span>
                <span className="sr-only">Large text</span>
              </button>
            )}
            {cardsButton && <span className="wide-only">{cardsButton}</span>}
            {open && !phone && (
              <div className="view-toggle" role="group" aria-label="View">
                <button type="button" aria-pressed={view === "chat"} onClick={() => setView("chat")}>Chat</button>
                <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>Map</button>
              </div>
            )}
            {open && (
              <div className="more" ref={menuRef}>
                <button
                  type="button"
                  className="more-btn"
                  aria-label="Chat options"
                  aria-haspopup="menu"
                  aria-expanded={menu}
                  data-tip="Text size, study cards, rename, what this chat used"
                  data-tip-end=""
                  onClick={() => setMenu((m) => !m)}
                >
                  <Icon name="more" />
                </button>
                {saveChat > 0 && (
                  <SaveMenu key={saveChat} open className="save-chat" build={() => chatDoc(open.conversation.id)}
                    onClose={((mine) => () => setSaveChat((n) => (n === mine ? 0 : n)))(saveChat)} />
                )}
                {menu && (
                  <div className="more-menu" role="menu" aria-label="Chat options">
                    {phone && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={view === "map"}
                        onClick={() => {
                          setView((v) => (v === "map" ? "chat" : "map"));
                          setMenu(false);
                        }}
                      >
                        Map view
                      </button>
                    )}
                    {!phone && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={largeText}
                        onClick={() => {
                          setLargeText((l) => !l);
                          setMenu(false);
                        }}
                      >
                        Larger text
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(false);
                        setAnswerAs(true);
                      }}
                    >
                      Answer as…
                    </button>
                    {questions > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          setSaveChat((n) => n + 1);
                        }}
                      >
                        Save this chat…
                      </button>
                    )}
                    {questions > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          setCards({ kind: "chat", conversation: open.conversation, messages: open.messages, branches: open.branches });
                        }}
                      >
                        Study cards
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(false);
                        setRenaming(open.conversation.title);
                      }}
                    >
                      Rename chat
                    </button>
                    <p className="more-cost">
                      This chat: {chatCost ?? "nothing used yet"}
                      <small>{usageDetail(open.usage)}</small>
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </header>
        {open && view === "chat" && (folded.size > 0 || olderOpen) && (
          <div className="fold-bar">
            {folded.size > 0 && (
              <button type="button" className="fold-all" onClick={unfoldAll} data-tip="Show every question and answer">
                <Icon name="unfold" />
                {folded.size} folded · Unfold all
              </button>
            )}
            {olderOpen && (
              <button type="button" className="fold-all" onClick={foldOlder} data-tip="Fold all but the last two questions">
                <Icon name="fold" />
                Fold older
              </button>
            )}
          </div>
        )}

        {view === "map" && open ? (
          <ChatMap
            chatId={open.conversation.id}
            items={outline}
            nested={nested}
            openBranchId={branch?.thread.id ?? null}
            onJump={jumpTo}
            onOpenBranch={(t) => void openBranch(t)}
          />
        ) : (
          <>
            <div
              className={`msgs${markHover ? " on-mark" : ""}${notesSide ? " notes-side" : ""}`}
              aria-live="polite"
              ref={msgsRef}
              title={markHover ? `Open branch: ${markHover}` : undefined}
              onScroll={() => {
                setPending(msgsRef.current ? readHighlight(msgsRef.current) : null);
                setPeek(null);
                trackReading();
              }}
              onClick={onMsgsClick}
              onMouseMove={onMsgsMove}
            >
              <div className="col" ref={colRef} style={margin ? { marginLeft: margin.colX, marginRight: 0 } : undefined}>
                <div className="q-sticky">
                  {stickyQ && (
                    <button
                      type="button"
                      className="q-sticky-bar"
                      title="Go to the start of this answer"
                      onClick={() => document.getElementById(`msg-${stickyQ.id}`)?.scrollIntoView({ block: "start" })}
                    >
                      <span className="num">{stickyQ.number}</span>
                      <span className="text">{stickyQ.text}</span>
                      <span className="back"><Icon name="totop" /> Start of this answer</span>
                    </button>
                  )}
                </div>
                {open?.runningNote && (
                  <RunningNoteBar threadId={open.mainThread.id} note={open.runningNote} onChange={(n) => setNoteOf(open.mainThread.id, n)} />
                )}
                <MessageList
                  messages={open?.messages ?? []}
                  streaming={mainStreaming}
                  looking={streams.lookingOf(open?.mainThread.id)}
                  searching={streams.searchingOf(open?.mainThread.id)}
                  {...(open ? { chatTitle: open.conversation.title } : {})}
                  branchesByMessage={branchesByMessage}
                  onOpenBranch={(t) => void openBranch(t)}
                  onRetry={(m) => void sendMain({ retryMessageId: m.id })}
                  onReply={(request) => void sendMain({ content: request })}
                  onRedo={(q, content, how, better) => void redoMain(q, content, how, better)}
                  onShowVersion={(m, n) => void showVersion(m, n)}
                  onDeleteVersion={(m, n) => void deleteVersion(m, n)}
                  kept={kept}
                  tip={!tipDone && (open?.branches.length ?? 0) === 0}
                  onCloseTip={closeTip}
                  notesByMessage={notesByMessage}
                  broughtByMessage={broughtByMessage}
                  openThread={openThread}
                  {...(saw ? { saw } : {})}
                  onEditNote={editNote}
                  onDeleteNote={deleteNote}
                  onShowNote={showNote}
                  personaOf={(id) => personaOf(personas, id)}
                  highlightable
                  folded={folded}
                  onUnfold={(id) => open && reveal(open.conversation.id, id)}
                  onFold={foldOne}
                />
                {mainError && <p role="alert" className="error">{mainError}</p>}
                <div ref={endRef} />
              </div>
              <MarginNotes
                marks={marks}
                scrollRef={msgsRef}
                columnRef={colRef}
                openBranchId={branch?.thread.id ?? null}
                onOpen={(t) => void openBranch(t)}
                onAskAnother={askAnother}
                info={branchInfo}
                nameOf={(b) => (broughtIds.has(b.id) ? `${branchName(b)} ✓` : branchName(b))}
                compact={marginOn}
                hoverKey={hoverKey}
                onHover={setHoverKey}
                peek={peek}
                onPeek={setPeek}
              />
            </div>

            {empty && mainStreaming === null && (
              <div className="setup-wrap">
                {/* Design review 4.1: welcome, About you and Answer as sit together, just above the message box. */}
                <p className="welcome">
                  Ask your first question. Then select any part of an answer to ask about it on the side.
                </p>
                {profile && !hasBackground && !aboutAsked && (
                  <AboutCard onWrite={() => void openAbout()} onSkip={skipAbout} />
                )}
                <ChatSetup
                  value={setup}
                  onChange={setSetup}
                  personas={personas}
                  hasBackground={hasBackground}
                  onWriteOwn={() => setPersonaForm({ from: "setup" })}
                />
              </div>
            )}
            <Composer
              label="Your message"
              placeholder={!phone && open?.messages.some((m) => m.role === "assistant")
                ? "Ask a question, or select words above to branch"
                : "Ask a question"}
              hint
              busy={mainStreaming !== null}
              onSend={(text) => void sendMain({ content: text })}
              onStop={() => open && streams.stop(open.mainThread.id)}
            />
          </>
        )}
        </>
        )}
      </main>
      </TopicCheck.Provider>

      {aboutOpen && profile && (
        <AboutYou
          background={profile.background}
          personas={personas}
          onSaveBackground={saveBackground}
          onNewPersona={() => setPersonaForm({ from: "about" })}
          onEditPersona={(persona) => setPersonaForm({ persona, from: "about" })}
          onDeletePersona={removePersona}
          onClose={() => setAboutOpen(false)}
        />
      )}
      {answerAs && open && (
        <AnswerAs
          value={setupOf(open.conversation)}
          pick={answerAsPick}
          personas={personas}
          hasBackground={hasBackground}
          onWriteOwn={() => setPersonaForm({ from: "answer-as" })}
          onSave={saveAnswerAs}
          onClose={() => {
            setAnswerAs(false);
            setAnswerAsPick(null);
          }}
        />
      )}
      {personaForm && (
        <PersonaForm persona={personaForm.persona} onSave={savePersona} onClose={() => setPersonaForm(null)} />
      )}
      {cards && (
        <StudyCards source={cards} onClose={() => setCards(null)} onRevised={(t) => changedOnRevision(t.id, { thread: t })} />
      )}
      {branch && !marginOn && <div className="shade" aria-hidden="true" onClick={closeBranch} />}
      {margin?.arrow && (
        <svg className="mb-arrow" aria-hidden="true">
          {/* Side chat polish (12 Dec): a dot at the end of the line of text, a thin line to the card. No curl. */}
          <circle className="dot" cx={margin.arrow.x0} cy={margin.arrow.y0} r={3.5} />
          <path
            d={`M${margin.arrow.x0} ${margin.arrow.y0} C ${(margin.arrow.x0 + margin.arrow.x1) / 2} ${margin.arrow.y0}, ${(margin.arrow.x0 + margin.arrow.x1) / 2} ${margin.arrow.y1}, ${margin.arrow.x1} ${margin.arrow.y1}`}
          />
        </svg>
      )}
      {branch && (
        <BranchPanel
          thread={branch.thread}
          messages={branch.messages}
          streaming={sideStreaming}
          looking={streams.lookingOf(branch.thread.id)}
          searching={streams.searchingOf(branch.thread.id)}
          runningNote={branch.runningNote ?? null}
          onRunningNote={(n) => setNoteOf(branch.thread.id, n)}
          error={streams.errorOf(branch.thread.id)}
          busy={sideStreaming !== null}
          fromNumber={branchFrom}
          onShowSource={showBranchSource}
          onBackToMain={() => {
            showBranchSource();
            closeBranch();
          }}
          onSend={(text) => void sendBranch({ content: text })}
          onRetry={(m) => void sendBranch({ retryMessageId: m.id })}
          onRedo={(q, content, how, better) => void redoBranch(q, content, how, better)}
          onShowVersion={(m, n) => void showVersion(m, n)}
          onDeleteVersion={(m, n) => void deleteVersion(m, n)}
          source={branch.source ?? null}
          onShowStartVersion={(s) => void showSourceVersion(s)}
          onStop={() => streams.stop(branch.thread.id)}
          onRename={renameBranch}
          onClose={closeBranch}
          keyPoints={branch.keyPoints ?? null}
          autoQuiz={quizFor === branch.thread.id}
          onKeyPoints={(keyPoints, thread) => {
            setBranch((b) => (b && b.thread.id === thread.id ? { ...b, keyPoints } : b));
            replaceBranchThread(thread);
            refreshRevision();
          }}
          onThread={(thread) => {
            replaceBranchThread(thread);
            refreshRevision();
          }}
          width={branchW}
          onWidth={setBranchW}
          card={margin?.card ?? null}
          siblings={open?.branches.filter((t) => groupKey(t) === groupKey(branch.thread)) ?? [branch.thread]}
          onPickSibling={(t) => void openBranch(t)}
          onAskAnother={() => askAnother(branch.thread)}
          trail={branchTrail}
          onGoTo={(t) => void goToLevel(t)}
          onBox={(el) => (sideBoxRef.current = el)}
          onMsgsClick={onSideClick}
          branchesByMessage={branchesByMessage}
          onOpenBranch={(t) => void openBranch(t)}
          brought={open?.notes.find((n) => n.kind === "brought" && n.branchThreadId === branch.thread.id) ?? null}
          onBringBack={(body) => bringBack(branch.thread, body)}
          onDraft={async () => (await api.bringBackDraft(branch.thread.id)).draft}
          broughtByMessage={broughtByMessage}
          openThread={openThread}
          onEditNote={editNote}
          onDeleteNote={deleteNote}
          {...(saw ? { saw } : {})}
        />
      )}

      <SearchPalette open={searching} recent={conversations} onClose={() => setSearching(false)} onPick={(h) => void pickHit(h)} />

      {noteDraft && (
        <div
          className="note-float"
          role="dialog"
          aria-label="New note"
          style={{
            top: Math.max(8, Math.min(noteDraft.top + 70, window.innerHeight - 230)),
            left: winW < 760 ? 12 : Math.min(Math.max(noteDraft.left - 160, 12), winW - 340),
          }}
        >
          <p className="note-float-quote">Your note on “{shortQuote(noteDraft.quote)}”</p>
          <NoteBox initial="" saveLabel="Save note" onSave={saveNote} onCancel={() => setNoteDraft(null)} />
        </div>
      )}

      {pending && (
        <div className="ask-float" style={{ top: pending.top, left: winW < 760 ? winW / 2 : Math.min(Math.max(pending.left, 290), winW - 290) }}>
          {existingForPending && (
            <button
              type="button"
              className="ghost"
              // Keep the selection while clicking.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void openBranch(existingForPending)}
            >
              Open existing branch
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void askAboutHighlight()}
          >
            Ask about this
          </button>
          {!pending.threadId && (
          <button
            type="button"
            className="ghost note-add"
            title="Write your own note on these words"
            onMouseDown={(e) => e.preventDefault()}
            onClick={startNote}
          >
            Add a note
          </button>
          )}
          {!existingForPending &&
            QUICK_QUESTIONS.map((q) => (
              <button
                key={q.label}
                type="button"
                className="quick"
                title={q.ask(pending.quote)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void askAboutHighlight(q.ask)}
              >
                {q.label}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
