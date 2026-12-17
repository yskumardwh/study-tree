import { useEffect, useState } from "react";
import { api } from "./api.ts";

/**
 * Phase 1a slice 4 (16 Dec): in a chat that studies from your books, the subject (and topic) it answers from.
 * Shown where the web search switch is in other chats: book chats answer from the books and don't search the web.
 */
export function BookChatTag(props: { subjectId: string; topicId: string | null }) {
  const [names, setNames] = useState<{ subject: string; topic: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    api.library().then(
      (r) => {
        const s = r.subjects.find((x) => x.id === props.subjectId);
        if (live && s) setNames({ subject: s.name, topic: s.topics.find((t) => t.id === props.topicId)?.title ?? null });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [props.subjectId, props.topicId]);
  if (!names) return null;
  return (
    <span
      className="head-book"
      role="note"
      data-tip="Answers in this chat come from your books for this subject, with their pages. Follow-up questions are answered by Claude Haiku; Explain better asks Claude Sonnet. Web search is off here."
    >
      From your books: {names.subject}
      {names.topic && <span className="hb-topic"> · {names.topic}</span>}
    </span>
  );
}
