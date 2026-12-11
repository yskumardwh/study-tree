import { lazy, Suspense, useCallback, useEffect, useRef, useState, type Ref, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import type { Conversation, Message, RevisionItem, Thread, ThreadDetail } from "@study-tree/contracts";
import { AnswerText } from "./AnswerText.tsx";
import { api } from "./api.ts";
import {
  buildChatDeck, buildTopicDeck, deckMarkdown, fileNameOf, offlineHtml, spineOf, type Deck, type StudyCard,
} from "./studyCards.ts";
import "./studyCards.css";
import cardsCss from "./studyCards.css?raw";

const Diagram = lazy(() => import("./Diagram.tsx").then((m) => ({ default: m.Diagram })));

/** What the cards are made from: one chat, or one Revision topic. */
export type CardsSource =
  | { kind: "chat"; conversation: Conversation; messages: Message[]; branches: Thread[] }
  | { kind: "topic"; name: string; items: RevisionItem[] };

type Note = { text: string; error?: boolean } | null;

/**
 * E, study cards (11 Dec): the chat as a row of cards, full screen over the app.
 * Arrows, ← →, Home/End, swipe on a phone, or the tree at the bottom to jump. Esc or Close goes back.
 * Copy as Markdown, Download (one HTML file that works offline), Print, Save as PDF (the print window's PDF printer).
 * No Claude calls: the cards use what is already saved.
 */
export function StudyCards(props: { source: CardsSource; onClose: () => void }) {
  const { source, onClose } = props;
  const [deck, setDeck] = useState<Deck | null>(null);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(0);
  const [note, setNote] = useState<Note>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const spineRef = useRef<SVGSVGElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    const threads = source.kind === "chat" ? source.branches : source.items.map((i) => i.thread);
    Promise.all(threads.map((t) => api.getThread(t.id).catch(() => null)))
      .then((found) => {
        if (!live) return;
        const details = found.filter((d): d is ThreadDetail => d !== null);
        setDeck(source.kind === "chat" ? buildChatDeck(source, details) : buildTopicDeck(source.name, source.items, details));
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [source]);

  const total = deck?.cards.length ?? 0;
  const go = useCallback((i: number) => setAt(Math.max(0, Math.min(total - 1, i))), [total]);

  // Full screen: the page behind does not scroll, focus comes back to where it was, and Print shows only the cards.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    document.body.classList.add("sc-open");
    boxRef.current?.focus();
    return () => {
      document.body.classList.remove("sc-open");
      before?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]");
      let used = true;
      if (e.key === "Escape") onClose();
      else if (typing) used = false;
      else if (e.key === "ArrowRight") go(at + 1);
      else if (e.key === "ArrowLeft") go(at - 1);
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(total - 1);
      else used = false;
      if (used) {
        e.preventDefault();
        e.stopPropagation(); // the chat's own keys (Esc closes the branch) wait until the cards are closed
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [at, go, onClose, total]);

  function say(text: string, error = false) {
    setNote({ text, ...(error ? { error } : {}) });
  }

  async function copyMarkdown() {
    if (!deck) return;
    try {
      await navigator.clipboard.writeText(deckMarkdown(deck));
      say("Copied as Markdown. Paste it into any notes app.");
    } catch {
      say("Couldn't copy. Click the page once and try again.", true);
    }
  }

  async function download() {
    if (!deck || !stageRef.current || !spineRef.current) return;
    // Wait (a little) for diagrams still being drawn, so the file has them.
    for (let i = 0; i < 30 && stageRef.current.querySelector(".diagram-wait"); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const stage = stageRef.current.cloneNode(true) as HTMLElement;
    // Buttons that only work inside the app.
    stage.querySelectorAll(".diagram-tools, dialog, .code-bar button").forEach((el) => el.remove());
    stage.querySelectorAll("[inert]").forEach((el) => el.removeAttribute("inert"));
    const html = offlineHtml(deck, cardsCss, stage.outerHTML, spineRef.current.outerHTML);
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileNameOf(deck);
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    say(`Downloaded ${a.download}. It opens in any browser, offline.`);
  }

  function print(pdf: boolean) {
    say(pdf ? "In the print window, pick “Save as PDF” as the printer." : "One card per page.");
    // Let the note show before the print window takes over.
    window.setTimeout(() => window.print(), pdf ? 300 : 0);
  }

  function onTouchStart(e: TouchEvent) {
    touchX.current = e.touches[0]?.clientX ?? null;
  }
  function onTouchEnd(e: TouchEvent) {
    const x0 = touchX.current;
    touchX.current = null;
    const x1 = e.changedTouches[0]?.clientX;
    if (x0 === null || x1 === undefined || Math.abs(x1 - x0) < 40) return;
    go(at + (x1 < x0 ? 1 : -1));
  }

  const title = source.kind === "chat" ? source.conversation.title : source.name;
  const emoji = source.kind === "chat" ? source.conversation.emoji : null;

  return createPortal(
    <div className="sc-overlay" role="dialog" aria-modal="true" aria-label="Study cards" tabIndex={-1} ref={boxRef}>
      <div className="sc-bar" role="toolbar" aria-label="Study cards tools">
        <span className="sc-name">{emoji ? `${emoji} ` : ""}{title}</span>
        {deck && <span className="sc-count" aria-live="polite">{at + 1} / {total}</span>}
        <button type="button" className="sc-btn" disabled={!deck} onClick={() => void copyMarkdown()}>Copy as Markdown</button>
        <button type="button" className="sc-btn main" disabled={!deck} onClick={() => void download()}>Download (works offline)</button>
        <button type="button" className="sc-btn" disabled={!deck} onClick={() => print(false)}>Print</button>
        <button type="button" className="sc-btn" disabled={!deck} onClick={() => print(true)}>Save as PDF</button>
        <button type="button" className="sc-btn" onClick={onClose}>Close</button>
      </div>
      {note && <p className={note.error ? "sc-note error" : "sc-note"} role="status">{note.text}</p>}

      {failed && <p className="sc-wait" role="alert">Couldn't load the cards. Close and try again.</p>}
      {!deck && !failed && <p className="sc-wait">Making your cards…</p>}
      {deck && (
        <>
          <div className="sc-stage" ref={stageRef} aria-roledescription="carousel" aria-label={`${title}: study cards`}
            onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
            <button type="button" className="sc-nav sc-prev" aria-label="Previous card" disabled={at === 0} onClick={() => go(at - 1)}>‹</button>
            <button type="button" className="sc-nav sc-next" aria-label="Next card" disabled={at === total - 1} onClick={() => go(at + 1)}>›</button>
            {deck.cards.map((c, i) => (
              <Card key={c.id} card={c} deck={deck} index={i} at={at} onPick={go} />
            ))}
          </div>
          <div className="sc-spine">
            <Spine deck={deck} at={at} onPick={go} svgRef={spineRef} />
            <p className="sc-hint">
              <span className="sc-hint-wide">← → to move · click a card or the tree to jump · Esc to close</span>
              <span className="sc-hint-phone">Swipe to move · tap the tree to jump</span>
            </p>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

function Card(props: { card: StudyCard; deck: Deck; index: number; at: number; onPick: (i: number) => void }) {
  const { card: c, deck, index, at } = props;
  const d = Math.max(-2, Math.min(2, index - at));
  const here = d === 0;
  return (
    <section
      className={`sc-card sc-${c.kind}`}
      data-d={d}
      role="group"
      aria-roledescription="card"
      aria-label={`${index + 1} of ${deck.cards.length}: ${c.title}`}
      aria-hidden={!here}
      onClick={() => !here && props.onPick(index)}
    >
      <div className="sc-inner" inert={!here}>
        {c.kind === "cover" ? (
          <>
            {deck.emoji && <div className="sc-emoji" aria-hidden="true">{deck.emoji}</div>}
            <h2>{c.title}</h2>
            <p className="sc-meta">{c.label}</p>
            {c.lead.map((p) => <p key={p} className="sc-p">{p}</p>)}
            <svg className="sc-sprig" width="160" height="40" viewBox="0 0 160 40" aria-hidden="true">
              <path d="M4 30 H156" stroke="#9bb58c" strokeWidth="2" />
              <circle cx="20" cy="30" r="5" fill="#0f6e62" />
              <circle cx="60" cy="30" r="5" fill="#0f6e62" />
              <circle cx="110" cy="30" r="5" fill="#0f6e62" />
              <path d="M60 30 q8 -16 22 -18" stroke="#9bb58c" strokeWidth="2" fill="none" />
              <ellipse cx="86" cy="12" rx="8" ry="5" fill="#8cc070" stroke="#4f7f3f" />
            </svg>
          </>
        ) : (
          <>
            <p className="sc-kind">
              {c.kind === "question" && <span className="sc-n" aria-hidden="true">{c.number}</span>}
              {c.kind === "branch" && <span className="sc-leaf" aria-hidden="true" />}
              <span>{c.kind === "question" ? `Question ${c.number}` : c.label}</span>
              {c.context && <span className="sc-ctx">· {c.context}</span>}
            </p>
            <h2>{c.title}</h2>
            {c.quote && <p className="sc-quote">From “<mark>{c.quote}</mark>”</p>}
            <div className="sc-body">
              {c.lead.map((p) => <p key={p} className="sc-p">{p}</p>)}
              {c.points.length > 0 && (c.numbered
                ? <ol>{c.points.map((p, i) => <li key={i}>{p}</li>)}</ol>
                : <ul>{c.points.map((p, i) => <li key={i}>{p}</li>)}</ul>)}
              {c.diagram && (
                <Suspense fallback={<p className="diagram-wait">Drawing the diagram…</p>}>
                  <Diagram code={c.diagram} />
                </Suspense>
              )}
              {c.full && (
                <details className="sc-full">
                  <summary>{c.kind === "branch" ? "Whole branch" : "Full answer"}</summary>
                  <div className="sc-answer"><AnswerText text={c.full} drawDiagrams /></div>
                </details>
              )}
            </div>
            <div className="sc-foot">
              {c.tags.map((t) => <span key={t} className="sc-tag">{t}</span>)}
              {c.branchCount ? (
                <span className="sc-branches"><span className="sc-leaf" aria-hidden="true" />
                  {c.branchCount === 1 ? "1 branch from this answer" : `${c.branchCount} branches from this answer`}</span>
              ) : null}
              <span className="sc-from">{c.source}</span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Spine(props: { deck: Deck; at: number; onPick: (i: number) => void; svgRef: Ref<SVGSVGElement> }) {
  const nodes = spineOf(props.deck);
  const step = nodes.length > 1 ? nodes[1]!.x - nodes[0]!.x : 40;
  const r = Math.max(4, Math.min(9, step * 0.4));
  const last = nodes.at(-1)?.x ?? 30;
  return (
    <svg ref={props.svgRef} className="sc-tree" viewBox="0 0 780 86" role="group" aria-label="Where you are">
      <path d={`M30 58 H${Math.max(last, 31)}`} className="sc-trunk" />
      {nodes.map((n, i) => n.kind === "branch" && (
        <path key={`s${i}`} className="sc-twig"
          d={`M${n.parentX ?? n.x} 58 C ${(n.parentX ?? n.x) + 14} 58, ${n.x - 14} ${n.y}, ${n.x} ${n.y}`} />
      ))}
      {nodes.map((n, i) => (
        <g key={i} className={`sc-node sc-node-${n.kind}${i === props.at ? " on" : ""}`} tabIndex={0} role="button"
          aria-label={n.label} aria-current={i === props.at ? "true" : undefined}
          onClick={() => props.onPick(i)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              props.onPick(i);
            }
          }}>
          {n.kind === "branch" ? (
            // The tilt sits on a wrapper: on the leaf itself it fought the scale that marks the card you are on.
            <g transform={`rotate(-18 ${n.x} ${n.y})`}><ellipse cx={n.x} cy={n.y} rx={r + 1} ry={(r + 1) * 0.6} /></g>
          ) : (
            <circle cx={n.x} cy={n.y} r={r} />
          )}
          {n.kind === "question" && r >= 8 && (
            <text x={n.x} y={n.y + 4} textAnchor="middle">{props.deck.cards[i]!.number}</text>
          )}
        </g>
      ))}
    </svg>
  );
}
