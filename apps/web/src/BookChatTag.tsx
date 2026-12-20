import { useEffect, useState } from "react";
import type { Subject } from "@study-tree/contracts";
import { api } from "./api.ts";
import { WriteAnswer } from "./MyAnswer.tsx";

/** Phase 1a slice 5: what exam practice gives, for each kind of exam. */
function examTip(s: Subject): string {
  const shape = s.examKind === "university"
    ? "Model 10-mark and 5-mark answers from this topic's pages, with the diagram to draw"
    : "5 multiple-choice questions from this topic's pages, each with its reason and page";
  return `${shape}${s.numericals ? ", then worked problems" : ""} (Claude Sonnet, about 4 cents).`;
}

/**
 * Phase 1a slice 4 (16 Dec): in a chat that studies from your books, the subject (and topic) it answers from.
 * Shown where the web search switch is in other chats: book chats answer from the books and don't search the web.
 * Slice 5: in a topic's chat, Exam practice asks for practice in the shape of the subject's exam.
 */
export function BookChatTag(props: {
  subjectId: string; topicId: string | null; busy: boolean; onExam: (title: string) => void;
  /** R2 (19 Dec): Check my answer, when its switch is on. */
  onCheckAnswer?: (question: string, answer: string) => void;
}) {
  const [found, setFound] = useState<{ subject: Subject; topic: string | null } | null>(null);
  const [myAnswer, setMyAnswer] = useState(false);
  const [writing, setWriting] = useState(false);
  useEffect(() => {
    let live = true;
    api.myAnswer().then((s) => live && setMyAnswer(s.on), () => undefined);
    api.library().then(
      (r) => {
        const s = r.subjects.find((x) => x.id === props.subjectId);
        if (live && s) setFound({ subject: s, topic: s.topics.find((t) => t.id === props.topicId)?.title ?? null });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [props.subjectId, props.topicId]);
  if (!found) return null;
  const { subject, topic } = found;
  return (
    <>
      <span
        className="head-book"
        role="note"
        data-tip="Answers in this chat come from your books for this subject, with their pages. Follow-up questions are answered by Claude Haiku; Explain better asks Claude Sonnet. Web search is off here."
      >
        From your books: {subject.name}
        {topic && <span className="hb-topic"> · {topic}</span>}
      </span>
      {topic && (
        <button type="button" className="head-exam" disabled={props.busy} data-tip={examTip(subject)} onClick={() => props.onExam(topic)}>
          Exam practice
        </button>
      )}
      {topic && myAnswer && props.onCheckAnswer && (
        <button
          type="button"
          className="head-exam"
          disabled={props.busy}
          data-tip="Write an exam answer; each point is checked against your books, with the page (Claude Haiku, about a third of a cent)."
          onClick={() => setWriting(true)}
        >
          Write an answer
        </button>
      )}
      {writing && topic && props.onCheckAnswer && <WriteAnswer topic={topic} onCheck={props.onCheckAnswer} onClose={() => setWriting(false)} />}
    </>
  );
}
