import { createContext, useContext, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { parsePicture, PictureBlock } from "./Picture.tsx";
import { rehypeCites, type PageLink } from "./citations.ts";

/**
 * Teaching blocks (12 Dec, B1): the AI marks parts of an answer as ```keyidea, ```steps, ```example, ```watchout
 * or ```check; these draw them. The AI's own words stay as they are, so highlights and branches work inside a block.
 * The app's labels ("Key idea", the A–D letters, "B is right.") carry data-no-anchor and never count in highlight
 * positions. A block that can't be read shows its text as it is, never an error.
 */
export const BLOCK_KINDS = ["keyidea", "steps", "example", "watchout", "check", "picture"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
export const isBlockKind = (lang: string | null): lang is BlockKind => (BLOCK_KINDS as readonly string[]).includes(lang ?? "");

const LABEL: Record<Exclude<BlockKind, "check" | "steps" | "picture">, string> = {
  keyidea: "Key idea",
  example: "Example",
  watchout: "Watch out",
};

/**
 * True inside an answer that is still arriving. When it finishes, the saved answer is drawn in its place, so a
 * choice made in a Check yourself card before then would be lost (15 Dec bug). Cards wait until the answer is saved.
 */
export const LiveAnswer = createContext(false);
/**
 * Phase 1a slice 5 (16 Dec): in a chat about a syllabus topic, each Check yourself card reports its first answer
 * (right or not), so the topic can count as checked. Elsewhere this is null and nothing is sent.
 */
export const TopicCheck = createContext<((right: boolean) => void) | null>(null);

/** Numbered sources (20 Dec): the answer's numbering, so a label inside a block gets the same number as outside. */
export const Cites = createContext<{ order: Map<string, number>; pages: Map<string, PageLink> } | null>(null);

function Inner(props: { text: string }) {
  const cites = useContext(Cites);
  return <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={cites ? [[rehypeCites, cites]] : []}>{props.text}</Markdown>;
}

export function TeachingBlock(props: { kind: BlockKind; source: string }) {
  const { kind, source } = props;
  if (!source.trim()) return null;
  if (kind === "check") {
    const check = parseCheck(source);
    return check ? <CheckCard check={check} /> : <div className="tb tb-plain"><Inner text={source} /></div>;
  }
  if (kind === "picture") {
    // Picture block (12 Dec): drawn by the app; one it can't read shows as text.
    return parsePicture(source) ? <PictureBlock source={source} /> : <div className="tb tb-plain"><Inner text={source} /></div>;
  }
  if (kind === "steps") {
    return <div className="tb tb-steps"><Inner text={source} /></div>;
  }
  return (
    <aside className={`tb tb-${kind}`}>
      <p className="tb-tag" data-no-anchor="">{LABEL[kind]}</p>
      <Inner text={source} />
    </aside>
  );
}

export interface Check {
  question: string;
  options: { letter: string; text: string }[];
  answer: string;
  why: string;
}

/** A question, options A) to D) on their own lines, "Answer: B", "Why: …". Anything else: null (shown as text). */
export function parseCheck(source: string): Check | null {
  const question: string[] = [];
  const options: Check["options"] = [];
  let answer = "";
  let why = "";
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const opt = /^\**([A-D])[).:]\**\s+(.+)$/.exec(line);
    const ans = /^\**answer\**\s*:\**\s*\(?([A-D])\b/i.exec(line);
    const wh = /^\**why\**\s*:\**\s*(.+)$/i.exec(line);
    if (ans) answer = ans[1]!.toUpperCase();
    else if (wh) why = wh[1]!;
    else if (opt && !answer) options.push({ letter: opt[1]!, text: opt[2]! });
    else if (options.length === 0) question.push(line);
    else if (why) why += ` ${line}`;
  }
  if (question.length === 0 || options.length < 2 || !options.some((o) => o.letter === answer)) return null;
  return { question: question.join(" "), options, answer, why };
}

function CheckCard({ check }: { check: Check }) {
  const [picked, setPicked] = useState<string | null>(null);
  const live = useContext(LiveAnswer);
  const report = useContext(TopicCheck);
  // Only the first answer counts towards the topic: Try again is for learning, not for adding up right answers.
  const reported = useRef(false);
  const [canAsk, setCanAsk] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const questionRef = useRef<HTMLParagraphElement | null>(null);
  // "Ask why" only where you can branch: the main chat's answers.
  useEffect(() => setCanAsk(Boolean(cardRef.current?.closest("[data-highlightable]"))), []);
  const right = picked !== null && picked === check.answer;

  /** Selects the question, so the usual "ask about this" bubble appears and a branch can start from it. */
  function askWhy() {
    const q = questionRef.current;
    if (!q) return;
    const range = document.createRange();
    range.selectNodeContents(q);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  return (
    <div className={picked ? "tb tb-check done" : "tb tb-check"} ref={cardRef} role="group" aria-label="Check yourself">
      <p className="tb-tag" data-no-anchor="">Check yourself</p>
      <p className="tb-q" ref={questionRef}>{check.question}</p>
      <div className="tb-opts">
        {check.options.map((o) => {
          const state = picked === null ? "" : o.letter === check.answer ? " right" : o.letter === picked ? " wrong" : "";
          return (
            <button
              key={o.letter}
              type="button"
              className={`tb-opt${state}`}
              aria-pressed={picked === o.letter}
              disabled={picked !== null || live}
              onClick={() => {
                setPicked(o.letter);
                if (report && !reported.current) {
                  reported.current = true;
                  report(o.letter === check.answer);
                }
              }}
            >
              <b data-no-anchor="">{o.letter}</b>
              <span>{o.text}</span>
            </button>
          );
        })}
      </div>
      {live && <p className="tb-wait" data-no-anchor="">You can answer when the reply has finished.</p>}
      {/* Always in the page (hidden until you answer), so highlights after it never move. */}
      <p className="tb-why" aria-live="polite">
        <b data-no-anchor="">{picked === null ? "" : right ? "Right. " : `Not quite: ${check.answer} is right. `}</b>
        {check.why}
      </p>
      {picked !== null && (
        <div className="tb-check-foot" data-no-anchor="">
          <button type="button" onClick={() => setPicked(null)}>Try again</button>
          {canAsk && <button type="button" onClick={askWhy}>Ask why</button>}
        </div>
      )}
    </div>
  );
}
