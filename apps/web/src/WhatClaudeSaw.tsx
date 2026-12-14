import type { Message, Note } from "@study-tree/contracts";

/**
 * What Claude saw (12 Dec): in plain words, what went into one answer, so you can tell why Claude did or
 * didn't remember something. Read from the short record the server keeps with each answer.
 */

/** Question numbers in a thread: the n-th question asked there. */
function questionNumbers(messages: Message[]): Map<string, number> {
  const map = new Map<string, number>();
  let n = 0;
  for (const m of messages) if (m.role === "user") map.set(m.id, ++n);
  return map;
}

/** "Question 3", "Questions 3 and 4", "Questions 3 to 8". */
export function questionsText(nums: number[]): string {
  const s = [...new Set(nums)].sort((a, b) => a - b);
  if (s.length === 0) return "";
  if (s.length === 1) return `Question ${s[0]}`;
  const together = s.every((v, i) => i === 0 || v === s[i - 1]! + 1);
  if (s.length === 2) return `Questions ${s[0]} and ${s[1]}`;
  return together ? `Questions ${s[0]} to ${s.at(-1)}` : `Questions ${s.slice(0, -1).join(", ")} and ${s.at(-1)}`;
}

export function WhatClaudeSaw(props: {
  answer: Message;
  /** This thread's messages, in order. */
  messages: Message[];
  /** The main chat's messages (for a side chat's first level). */
  mainMessages: Message[];
  threadName: (threadId: string) => string;
  notes: Note[];
  costText: string | null;
  onGoTo?: ((messageId: string) => void) | undefined;
}) {
  const info = props.answer.contextInfo;
  if (!info) {
    return (
      <div className="saw" role="region" aria-label="What Claude saw">
        <p className="saw-none">Not recorded for answers from before 12 Dec.</p>
      </div>
    );
  }
  const side = info.levels.length > 0;
  const nums = questionNumbers(props.messages);
  const sent = new Set(info.messageIds);
  const at = props.messages.findIndex((m) => m.id === props.answer.id);
  const before = at === -1 ? props.messages : props.messages.slice(0, at);
  const asked = [...before].reverse().find((m) => m.role === "user");
  const earlier = before.filter((m) => m.role === "user" && m.id !== asked?.id);
  const included = earlier.filter((m) => sent.has(m.id)).map((m) => nums.get(m.id)!);
  // Long chats (13 Dec): earlier questions in the running note are not "left out"; they reach Claude as notes.
  const covers = info.runningNote?.coversQuestions ?? 0;
  const notSent = earlier.filter((m) => !sent.has(m.id));
  const inNotes = notSent.filter((m) => nums.get(m.id)! <= covers);
  const leftOut = notSent.filter((m) => nums.get(m.id)! > covers);
  const looked = info.lookups ?? [];
  const mainNums = questionNumbers(props.mainMessages);
  const brought = info.broughtNoteIds.map((id) => props.notes.find((n) => n.id === id)).filter((n): n is Note => Boolean(n));
  const tokens = props.answer.inputTokens !== null && props.answer.outputTokens !== null
    ? `${props.answer.inputTokens.toLocaleString()} tokens in, ${props.answer.outputTokens.toLocaleString()} out`
    : null;

  return (
    <div className="saw" role="region" aria-label="What Claude saw">
      <p className="saw-title">What Claude saw for this answer</p>
      <dl>
        <dt>Who answered</dt>
        <dd>
          {info.personaName} (an AI persona). Your About you:{" "}
          {info.search ? "not sent, because web search is on" : info.aboutYou ? "used" : "not used"}. This chat's goal:{" "}
          {info.goal ? "used" : "none set"}.
        </dd>

        {side && (
          <>
            <dt>Main chat</dt>
            <dd>
              {(() => {
                const q = info.levels[0]!.messageIds.map((id) => mainNums.get(id)).filter((n): n is number => n !== undefined);
                return q.length ? `${questionsText(q)}, up to the answer you highlighted.` : "The answer you highlighted.";
              })()}
            </dd>
            {info.levels.length > 1 && (
              <>
                <dt>Side chats above</dt>
                <dd>
                  {info.levels.slice(1).map((l, i) => (
                    <p key={l.threadId} className="saw-level" style={{ "--lc": `var(--l${i + 1})` } as React.CSSProperties}>
                      <i aria-hidden="true" />
                      Level {i + 1}, “{props.threadName(l.threadId)}”: its last {l.messageIds.length}{" "}
                      {l.messageIds.length === 1 ? "message" : "messages"}, up to the words you highlighted.
                    </p>
                  ))}
                </dd>
              </>
            )}
          </>
        )}

        <dt>{side ? "This side chat" : "Earlier messages"}</dt>
        <dd>
          {earlier.length === 0
            ? side ? "Nothing earlier: this was its first question." : "Nothing earlier: this was the first question."
            : included.length === 0
              ? "None of the earlier questions."
              : `${questionsText(included)} and ${included.length === 1 ? "its answer" : "their answers"}.`}
          {inNotes.length > 0 && (
            <span className="saw-notes">
              {questionsText(inNotes.map((m) => nums.get(m.id)!))}: in the notes so far (not word for word), with a list
              of the questions.
            </span>
          )}
          {looked.length > 0 && (
            <span className="saw-looked">
              Claude looked back at {questionsText(looked).replace(/^Q/, "q")} and read {looked.length === 1 ? "its" : "their"} full answer{looked.length === 1 ? "" : "s"}.
            </span>
          )}
          {leftOut.length > 0 && (
            <span className="saw-left-out">
              {questionsText(leftOut.map((m) => nums.get(m.id)!))} {leftOut.length === 1 ? "was" : "were"} left out: Claude sees
              {info.budget ? ` the recent messages only (about ${info.budget.toLocaleString()} tokens).` : ` the last ${info.window} messages only.`}{" "}
              {props.onGoTo && (
                <button type="button" onClick={() => props.onGoTo?.(leftOut[0]!.id)}>
                  Go to question {nums.get(leftOut[0]!.id)}
                </button>
              )}
            </span>
          )}
        </dd>

        {brought.length > 0 && (
          <>
            <dt>Brought back</dt>
            <dd>
              {brought.length === 1 ? "1 note" : `${brought.length} notes`} from side chats:{" "}
              {brought.map((n, i) => (
                <span key={n.id}>
                  {i > 0 && ", "}
                  <mark className="saw-quote">{n.quote.replace(/\s+/g, " ").slice(0, 60)}</mark>
                </span>
              ))}
            </dd>
          </>
        )}

        {(tokens || props.costText) && (
          <>
            {info.search && (
              <>
                <dt>Web search</dt>
                <dd>
                  {info.search.queries.length === 0
                    ? "On for this chat. Claude didn't search for this answer."
                    : <>Searched for: {info.search.queries.map((q) => `“${q}”`).join(", ")}.</>}
                </dd>
              </>
            )}
            <dt>Size</dt>
            <dd>{[tokens, props.costText].filter(Boolean).join(" · ")}</dd>
          </>
        )}
      </dl>
    </div>
  );
}
