import type { CSSProperties, ReactElement } from "react";
import type { Thread } from "@study-tree/contracts";
import { levelColour } from "./nesting.ts";
import { branchName } from "./names.ts";
import { shorten, type OutlineItem } from "./outline.ts";

/**
 * The open chat drawn as a tree (UI pass 2, 8d): your questions are dots on a trunk (numbered as in the chat),
 * a long answer's sections are small ticks (item 3), branches are yellow leaves, in the order they appear.
 * "You are here" marks the question you were reading (step 4's marker).
 */
export function ChatTree(props: {
  items: OutlineItem[];
  openBranchId: string | null;
  readingId: string | null;
  onJump: (messageId: string) => void;
  onSection: (answerId: string, index: number) => void;
  onOpenBranch: (thread: Thread) => void;
  /** Nested side chats (12 Dec): side chats inside each side chat; they sit indented under their parent. */
  nested?: Map<string, Thread[]> | undefined;
}) {
  if (props.items.length === 0) return null;
  const branchRow = (b: Thread, level = 1): ReactElement => (
    <li key={b.id} className={level > 1 ? "t-leaf nested" : "t-leaf"} data-level={level} style={{ "--lc": levelColour(level) } as CSSProperties}>
      <button
        type="button"
        className={b.id === props.openBranchId ? "row br here" : "row br"}
        aria-current={b.id === props.openBranchId ? "true" : undefined}
        aria-label={`Branch: ${branchName(b)}`}
        onClick={() => props.onOpenBranch(b)}
        title={branchName(b)}
      >
        <span className="leaf" aria-hidden="true" />
        <span className="txt">{branchName(b)}</span>
      </button>
      {(props.nested?.get(b.id)?.length ?? 0) > 0 && (
        <ul aria-label={`Side chats inside ${branchName(b)}`}>{props.nested!.get(b.id)!.map((k) => branchRow(k, level + 1))}</ul>
      )}
    </li>
  );
  return (
    <ul className="tree trunk" aria-label="Chat outline">
      {props.items.map((item) => {
        const here = item.question.id === props.readingId;
        return (
          <li key={item.question.id} className={here ? "t-q here" : "t-q"}>
            <button type="button" className="row q-row" onClick={() => props.onJump(item.question.id)} title={item.label}>
              <span className="node-dot" aria-hidden="true" />
              <span className="num" aria-hidden="true">{item.number}</span>
              <span className="txt">{shorten(item.label, 140)}</span>
              {!item.answer && <span className="row-tag">no answer</span>}
            </button>
            {here && <span className="here-tag">You are here</span>}
            {/* Refine 3: section headings only under the question you are reading; branches always. */}
            {item.parts.some((p) => here || p.kind === "branch") && (
              <ul>
                {item.parts.filter((p) => here || p.kind === "branch").map((p) =>
                  p.kind === "branch" ? (
                    branchRow(p.thread)
                  ) : (
                    <li key={`s${p.index}`} className="t-sec">
                      <button type="button" className="row sec" onClick={() => item.answer && props.onSection(item.answer.id, p.index)}>
                        <span className="txt">{p.text}</span>
                      </button>
                    </li>
                  ),
                )}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
