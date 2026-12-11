import type { Thread } from "@study-tree/contracts";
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
}) {
  if (props.items.length === 0) return null;
  const branchRow = (b: Thread) => (
    <li key={b.id} className="t-leaf">
      <button
        type="button"
        className={b.id === props.openBranchId ? "row br here" : "row br"}
        aria-current={b.id === props.openBranchId ? "true" : undefined}
        aria-label={`Branch: ${b.title}`}
        onClick={() => props.onOpenBranch(b)}
        title={b.title}
      >
        <span className="leaf" aria-hidden="true" />
        <span className="txt">{b.title}</span>
      </button>
    </li>
  );
  return (
    <ul className="tree trunk" aria-label="Chat outline">
      {props.items.map((item) => {
        const here = item.question.id === props.readingId;
        return (
          <li key={item.question.id} className="t-q">
            <div className="t-qrow">
              <button type="button" className="row q-row" onClick={() => props.onJump(item.question.id)} title={item.question.content}>
                <span className="node-dot" aria-hidden="true" />
                <span className="num" aria-hidden="true">{item.number}</span>
                <span className="txt">{shorten(item.question.content, 60)}</span>
                {!item.answer && <span className="row-tag">no answer</span>}
              </button>
              {here && <span className="here-tag">you are here</span>}
            </div>
            {item.parts.length > 0 && (
              <ul>
                {item.parts.map((p) =>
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
