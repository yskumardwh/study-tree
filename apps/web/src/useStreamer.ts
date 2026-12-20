import { useCallback, useRef, useState } from "react";
import type { CheckAnswerBody, Conversation, Message, SendMessageBody, Thread } from "@study-tree/contracts";
import { sendMessage } from "./api.ts";

export interface StreamHandlers {
  /** The question was saved (or, for "try again", found); the thread may have a new title. */
  onUser(message: Message, thread: Thread): void;
  /** The answer ended: complete, interrupted, or a partial answer kept after an error. */
  onAnswer(message: Message, conversation: Conversation | null): void;
  /** Answer check (19 Dec): the finished answer again, now with its check. Comes after onAnswer, maybe seconds later. */
  onCheck?(message: Message): void;
}

/** Adds a message to a list unless it is already there ("try again" sends back the same question). */
/** Adds a message, or puts the newer copy in its place (an edited question comes back with the same id). */
export function withMessage(list: Message[], m: Message): Message[] {
  return list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m];
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * Answers being streamed, one per thread. The main chat and every branch can stream at the same time;
 * each view asks only about its own thread, so a branch never shows (or stops) another thread's answer.
 */
export function useStreams() {
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Long chats (13 Dec): earlier questions Claude opened while answering, per thread. */
  const [looks, setLooks] = useState<Record<string, number[]>>({});
  // Web search (13 Dec): searches in this answer; "" while the search words are still coming.
  const [searches, setSearches] = useState<Record<string, string[]>>({});
  const aborts = useRef(new Map<string, AbortController>());

  const run = useCallback(async (threadId: string, body: SendMessageBody | CheckAnswerBody, on: StreamHandlers) => {
    if (aborts.current.has(threadId)) return; // one answer at a time per thread
    const controller = new AbortController();
    aborts.current.set(threadId, controller);
    setErrors((e) => without(e, threadId));
    setTexts((t) => ({ ...t, [threadId]: "" }));
    let text = "";
    let ended = false;
    try {
      await sendMessage(threadId, body, (event) => {
        if (event.type === "user") on.onUser(event.message, event.thread);
        else if (event.type === "search") {
          setSearches((s) => {
            const list = s[threadId] ?? [];
            const next = event.query && list.at(-1) === "" ? [...list.slice(0, -1), event.query] : event.query ? list : [...list, ""];
            return { ...s, [threadId]: next };
          });
        } else if (event.type === "lookup") {
          setLooks((l) => ({ ...l, [threadId]: [...(l[threadId] ?? []), event.question] }));
        } else if (event.type === "delta") {
          text += event.text;
          setTexts((t) => ({ ...t, [threadId]: text }));
        } else if (event.type === "done") {
          ended = true;
          on.onAnswer(event.message, event.conversation);
        } else if (event.type === "step") {
          // R2: Check my answer's progress, shown where the answer would stream.
          setTexts((t) => ({ ...t, [threadId]: `*${event.text}…*`.replace("……", "…") }));
        } else if (event.type === "check") {
          on.onCheck?.(event.message);
        } else {
          ended = true;
          if (event.message) on.onAnswer(event.message, null);
          setErrors((e) => ({ ...e, [threadId]: event.error }));
        }
      }, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrors((e) => ({ ...e, [threadId]: err instanceof Error ? err.message : String(err) }));
      }
    } finally {
      // Stopped by the learner: keep what arrived on screen (the server saves it as "interrupted").
      if (!ended && controller.signal.aborted && text) {
        on.onAnswer({
          id: `local-${Date.now()}`, threadId, role: "assistant", content: text, status: "interrupted",
          model: null, inputTokens: null, outputTokens: null, personaId: null, contextInfo: null, createdAt: new Date().toISOString(),
        }, null);
      }
      aborts.current.delete(threadId);
      setTexts((t) => without(t, threadId));
      setLooks((l) => without(l, threadId));
      setSearches((s) => without(s, threadId));
    }
  }, []);

  const stop = useCallback((threadId: string) => aborts.current.get(threadId)?.abort(), []);
  const clearError = useCallback((threadId: string) => setErrors((e) => without(e, threadId)), []);
  /** The answer so far for a thread, or null when it is not streaming. */
  const streamingOf = (threadId: string | null | undefined) =>
    threadId && threadId in texts ? texts[threadId]! : null;
  const errorOf = (threadId: string | null | undefined) => (threadId ? errors[threadId] ?? null : null);

  /** Long chats: the earlier questions Claude opened so far in the answer being streamed. */
  const lookingOf = (threadId: string | null | undefined) => (threadId ? looks[threadId] ?? [] : []);

  const searchingOf = (threadId: string | null | undefined) => (threadId ? searches[threadId] ?? [] : []);
  return { run, stop, clearError, streamingOf, errorOf, lookingOf, searchingOf };
}
