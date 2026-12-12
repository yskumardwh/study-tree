import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Conversation, SearchHit } from "@study-tree/contracts";
import { api } from "./api.ts";
import { shorten } from "./outline.ts";

/**
 * Ctrl+K (UI pass 2, 8b): search chat names, your questions and branch names; Enter opens the result.
 * With nothing typed it lists your recent chats, so it doubles as a quick switcher.
 */
export function SearchPalette(props: {
  open: boolean;
  recent: Conversation[];
  onClose: () => void;
  onPick: (hit: SearchHit) => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) {
      setQ("");
      setActive(0);
      d.showModal();
    } else if (!props.open && d.open) d.close();
  }, [props.open]);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) {
      setHits([]);
      return;
    }
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      api.search(text, ctrl.signal).then((r) => {
        setHits(r.hits);
        setActive(0);
      }).catch(() => undefined);
    }, 150);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const shown: SearchHit[] = q.trim().length >= 2
    ? hits
    : props.recent.slice(0, 8).map((c) => ({
        kind: "chat", conversationId: c.id, conversationTitle: c.title, emoji: c.emoji, text: c.title, messageId: null, threadId: null,
      }));

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && shown[active]) {
      e.preventDefault();
      props.onPick(shown[active]!);
    }
  }

  const label = { chat: "Chat", question: "Question", branch: "Branch", answer: "Answer" } as const;
  return (
    <dialog
      ref={ref}
      className="palette"
      aria-label="Search"
      onClose={props.onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <input
        aria-label="Search chats, branches and answers"
        placeholder="Search chats, branches and answers"
        value={q}
        autoFocus
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <ul role="listbox" aria-label="Results">
        {shown.map((h, i) => (
          <li
            key={`${h.kind}-${h.messageId ?? h.threadId ?? h.conversationId}`}
            role="option"
            aria-selected={i === active}
            className={i === active ? "on" : undefined}
            onMouseEnter={() => setActive(i)}
            onClick={() => props.onPick(h)}
          >
            <span className="p-emo" aria-hidden="true">{h.emoji ?? "·"}</span>
            <span className="p-text">
              {shorten(h.text, 80)}
              {h.kind !== "chat" && <small>{[h.conversationTitle, ...(h.path ?? [])].join(" › ")}</small>}
            </span>
            <span className="p-kind">{label[h.kind]}</span>
          </li>
        ))}
        {shown.length === 0 && q.trim().length >= 2 && <li className="p-none">Nothing found.</li>}
      </ul>
      <p className="p-help">↑ ↓ to move, Enter to open, Esc to close</p>
    </dialog>
  );
}
