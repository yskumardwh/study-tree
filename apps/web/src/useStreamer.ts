import { useCallback, useRef, useState } from "react";
import type { Conversation, Message, Thread } from "@study-tree/contracts";
import { sendMessage } from "./api.ts";

export interface StreamHandlers {
  /** The question was saved; the thread may have a new title (a branch's first question names it). */
  onUser(message: Message, thread: Thread): void;
  /** The answer ended: complete, interrupted, or a partial answer kept after an error. */
  onAnswer(message: Message, conversation: Conversation | null): void;
}

/**
 * Sends a question to one thread and streams the answer. Used by the main chat and the branch panel.
 * `streaming` is the answer so far (null when idle); `threadId` says which thread it belongs to,
 * so a view only shows a stream that is really its own.
 */
export function useStreamer() {
  const [streaming, setStreaming] = useState<string | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(async (target: string, content: string, on: StreamHandlers) => {
    setError(null);
    setStreaming("");
    setThreadId(target);
    const controller = new AbortController();
    abortRef.current = controller;
    let text = "";
    let ended = false;
    try {
      await sendMessage(target, content, (event) => {
        if (event.type === "user") on.onUser(event.message, event.thread);
        else if (event.type === "delta") {
          text += event.text;
          setStreaming(text);
        } else if (event.type === "done") {
          ended = true;
          on.onAnswer(event.message, event.conversation);
        } else {
          ended = true;
          if (event.message) on.onAnswer(event.message, null);
          setError(event.error);
        }
      }, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      // Stopped by the learner: keep what arrived on screen (the server saves it as "interrupted").
      if (!ended && controller.signal.aborted && text) {
        on.onAnswer({
          id: `local-${Date.now()}`, threadId: target, role: "assistant", content: text, status: "interrupted",
          model: null, inputTokens: null, outputTokens: null, createdAt: new Date().toISOString(),
        }, null);
      }
      setStreaming(null);
      setThreadId(null);
      abortRef.current = null;
    }
  }, []);

  const stop = useCallback(() => abortRef.current?.abort(), []);
  return { streaming, threadId, error, setError, run, stop };
}
