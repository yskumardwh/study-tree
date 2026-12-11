import type { Thread } from "@study-tree/contracts";
import { shorten, type OutlineItem } from "./outline.ts";

/**
 * Outline tree (proposal 10 Dec, 2a): under the open chat, each main question and the branches from its answer.
 * A question jumps to its place in the chat; a branch opens in the side panel.
 */
export function ChatTree(props: {
  items: OutlineItem[];
  openBranchId: string | null;
  onJump: (messageId: string) => void;
  onOpenBranch: (thread: Thread) => void;
}) {
  if (props.items.length === 0) return null;
  return (
    <ul className="tree" aria-label="Chat outline">
      {props.items.map((item) => (
        <li key={item.question.id}>
          <button type="button" className="row" onClick={() => props.onJump(item.question.id)} title={item.question.content}>
            <span className="ic" aria-hidden="true">?</span>
            <span className="txt">{shorten(item.question.content, 60)}</span>
            {!item.answer && <span className="row-tag">no answer</span>}
          </button>
          {item.branches.length > 0 && (
            <ul>
              {item.branches.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    className={b.id === props.openBranchId ? "row br here" : "row br"}
                    aria-current={b.id === props.openBranchId ? "true" : undefined}
                    onClick={() => props.onOpenBranch(b)}
                    title={b.title}
                  >
                    <span className="ic" aria-hidden="true">↳</span>
                    <span className="txt">{b.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}
