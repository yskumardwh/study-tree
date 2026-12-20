import { lazy, Suspense, useEffect, useRef, useState, type Ref, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import type { Conversation, Message, RevisionItem, Thread, ThreadDetail } from "@study-tree/contracts";
import { AnswerText } from "./AnswerText.tsx";
import { api } from "./api.ts";
import {
  buildChatDeck, buildTopicDeck, deckMarkdown, fileNameOf, minutesFor, offlineHtml, readProgress, saveProgress, spineOf,
  type Deck, type Mark, type StudyCard,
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
 * E, study cards (11 Dec), and v2, study mode (11 Dec, evening).
 * Study mode: the question alone; Show the answer (Space); then Not yet (1) or Knew it (2), which moves on.
 * An end screen gives the score and offers to go over the cards you missed. "Show answers" reads straight through.
 * Your marks and where you stopped are kept in this browser; a branch you knew counts as revised.
 * Save: Copy as Markdown, Download (one HTML file that works offline), Print, Save as PDF. No Claude calls.
 */
export function StudyCards(props: { source: CardsSource; onClose: () => void; onRevised?: (thread: Thread) => void }) {
  const { source, onClose } = props;
  const [deck, setDeck] = useState<Deck | null>(null);
  const [failed, setFailed] = useState(false);
  /** The cards in this round (indexes into deck.cards): all but the cover, or only the ones you missed. */
  const [order, setOrder] = useState<number[]>([]);
  /** -1: the cover; order.length: the end screen; else a card of the round. */
  const [pos, setPos] = useState(-1);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [carryOn, setCarryOn] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [hover, setHover] = useState<number | null>(null);
  const reelRef = useRef<HTMLDivElement | null>(null);
  const spineRef = useRef<SVGSVGElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    const threads = source.kind === "chat" ? source.branches : source.items.map((i) => i.thread);
    Promise.all(threads.map((t) => api.getThread(t.id).catch(() => null)))
      .then((found) => {
        if (!live) return;
        const details = found.filter((d): d is ThreadDetail => d !== null);
        const d = source.kind === "chat" ? buildChatDeck(source, details) : buildTopicDeck(source.name, source.items, details);
        const all = d.cards.map((_, i) => i).slice(1);
        const saved = readProgress(d.key);
        const ids = new Set(d.cards.map((c) => c.id));
        setMarks(Object.fromEntries(Object.entries(saved.marks).filter(([id]) => ids.has(id))));
        const k = saved.at ? all.findIndex((i) => d.cards[i]!.id === saved.at) : -1;
        setCarryOn(k > 0 ? k : null);
        setOrder(all);
        setDeck(d);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [source]);

  const card: StudyCard | null = deck && pos >= 0 && pos < order.length ? deck.cards[order[pos]!]! : null;
  const atEnd = deck !== null && pos >= order.length;
  /** The last card sums up: nothing to recall, so it is always open and not marked. */
  const summing = card?.kind === "learned";
  const answerShown = card !== null && (open || showAll || summing);

  // Keep your place and your marks. Opening the cards without moving keeps the old place.
  useEffect(() => {
    if (!deck || (pos === -1 && carryOn !== null)) return;
    saveProgress(deck.key, { at: card && pos > 0 ? card.id : null, marks });
  }, [deck, card, pos, marks, carryOn]);

  function go(p: number) {
    setPos(Math.max(-1, Math.min(order.length, p)));
    setOpen(false);
    setCarryOn(null);
  }

  function mark(m: Mark) {
    if (!card || summing) return;
    setMarks((all) => ({ ...all, [card.id]: m }));
    if (m === "knew" && card.kind === "branch") {
      api.markRevised(card.id).then(({ thread }) => props.onRevised?.(thread)).catch(() => undefined);
    }
    go(pos + 1);
  }

  function startOver(missedOnly: boolean) {
    if (!deck) return;
    if (missedOnly) {
      const missed = order.filter((i) => marks[deck.cards[i]!.id] === "notyet");
      const ids = new Set(missed.map((i) => deck.cards[i]!.id));
      setOrder(missed);
      setMarks((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !ids.has(id))));
    } else {
      setOrder(deck.cards.map((_, i) => i).slice(1));
      setMarks({});
    }
    setPos(0);
    setOpen(false);
  }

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
      const el = e.target instanceof HTMLElement ? e.target : null;
      const typing = el?.closest("input, textarea, [contenteditable]");
      const onControl = el?.closest("button, summary, [role='button'], [role='menuitem'], a");
      let used = true;
      if (e.key === "Escape") {
        if (menu) setMenu(false);
        else onClose();
      } else if (typing || menu) used = false;
      else if (e.key === " " && !onControl) {
        if (pos === -1) go(0);
        else if (card && !answerShown) setOpen(true);
        else used = false;
      } else if (e.key === "1" && card && answerShown && !showAll && !summing) mark("notyet");
      else if (e.key === "2" && card && answerShown && !showAll && !summing) mark("knew");
      else if (e.key === "ArrowRight") go(pos + 1);
      else if (e.key === "ArrowLeft") go(pos - 1);
      else if (e.key === "Home") go(-1);
      else if (e.key === "End") go(order.length);
      else used = false;
      if (used) {
        e.preventDefault();
        e.stopPropagation(); // the chat's own keys (Esc closes the branch) wait until the cards are closed
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // The Save menu opens with its first item focused, and closes on a click anywhere else.
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector("button")?.focus();
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node && menuRef.current?.parentElement?.contains(e.target))) setMenu(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menu]);

  function say(text: string, error = false) {
    setNote({ text, ...(error ? { error } : {}) });
  }

  async function copyMarkdown() {
    setMenu(false);
    if (!deck) return;
    try {
      await navigator.clipboard.writeText(deckMarkdown(deck));
      say("Copied as Markdown. Paste it into any notes app.");
    } catch {
      say("Couldn't copy. Click the page once and try again.", true);
    }
  }

  async function download() {
    setMenu(false);
    if (!deck || !reelRef.current || !spineRef.current) return;
    // Wait (a little) for diagrams still being drawn, so the file has them.
    for (let i = 0; i < 30 && reelRef.current.querySelector(".diagram-wait"); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const reel = reelRef.current.cloneNode(true) as HTMLElement;
    reel.removeAttribute("aria-hidden");
    // Buttons that only work inside the app.
    reel.querySelectorAll(".diagram-tools, dialog, .code-bar button").forEach((el) => el.remove());
    const spine = spineRef.current.cloneNode(true) as SVGSVGElement;
    spine.querySelectorAll(".knew, .notyet").forEach((el) => el.classList.remove("knew", "notyet"));
    const html = offlineHtml(deck, cardsCss, reel.outerHTML, spine.outerHTML);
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
    setMenu(false);
    say(pdf ? "In the print window, pick “Save as PDF” as the printer." : "One card per page, answers shown.");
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
    go(pos + (x1 < x0 ? 1 : -1));
  }

  function jump(i: number) {
    if (i === 0) return go(-1);
    const k = order.indexOf(i);
    if (k >= 0) go(k);
  }

  const title = source.kind === "chat" ? source.conversation.title : source.name;
  const emoji = source.kind === "chat" ? source.conversation.emoji : null;
  const studyCount = deck ? deck.cards.length - 1 : 0;
  const count = !deck ? "" : pos === -1 ? `${studyCount} ${studyCount === 1 ? "card" : "cards"}` : atEnd ? "Done" : `${pos + 1} / ${order.length}`;
  /** The deck card shown now (for the tree), or -1. */
  const current = pos === -1 ? 0 : card ? order[pos]! : -1;
  const missedCount = deck ? order.filter((i) => marks[deck.cards[i]!.id] === "notyet").length : 0;

  return createPortal(
    <div className="sc-overlay" role="dialog" aria-modal="true" aria-label="Study cards" tabIndex={-1} ref={boxRef}>
      <div className="sc-bar" role="toolbar" aria-label="Study cards tools">
        <span className="sc-name">{emoji ? `${emoji} ` : ""}{title}</span>
        {deck && <span className="sc-count" aria-live="polite">{count}</span>}
        <label className="sc-switch">
          <input type="checkbox" checked={showAll} disabled={!deck} onChange={(e) => setShowAll(e.target.checked)} />
          <span className="sc-track" aria-hidden="true" />
          Show answers
        </label>
        <div className="sc-save">
          <button type="button" className="sc-btn" disabled={!deck} aria-haspopup="menu" aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}>
            Save <span aria-hidden="true">▾</span>
          </button>
          {menu && (
            <div className="sc-menu" role="menu" aria-label="Save" ref={menuRef}>
              <button type="button" role="menuitem" onClick={() => void copyMarkdown()}>Copy as Markdown<small>Paste into any notes app</small></button>
              <button type="button" role="menuitem" onClick={() => void download()}>Download<small>One file, works offline</small></button>
              <button type="button" role="menuitem" onClick={() => print(false)}>Print<small>One card per page, answers shown</small></button>
              <button type="button" role="menuitem" onClick={() => print(true)}>Save as PDF<small>Pick “Save as PDF” in the print window</small></button>
            </div>
          )}
        </div>
        <button type="button" className="sc-btn" onClick={onClose}>Close</button>
      </div>
      <p className={note?.error ? "sc-note error" : "sc-note"} role="status">{note?.text}</p>

      {failed && <p className="sc-wait" role="alert">Couldn't load the cards. Close and try again.</p>}
      {!deck && !failed && <p className="sc-wait">Making your cards…</p>}
      {deck && (
        <>
          <div className={pos >= order.length - 1 ? "sc-solo last" : "sc-solo"} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
            {pos === -1 && <Cover deck={deck} cards={studyCount} carryOn={carryOn} onCarryOn={go} />}
            {card && (
              <CardView key={`${pos}:${card.id}`} card={card} open={answerShown} reveal={!showAll && !summing}
                onReveal={() => setOpen(true)} />
            )}
            {atEnd && <EndCard deck={deck} order={order} marks={marks} />}
          </div>

          <div className="sc-actions">
            {pos === -1 && <button type="button" className="sc-big go" onClick={() => go(0)}>Start</button>}
            {card && showAll && (
              <button type="button" className="sc-big go" onClick={() => go(pos + 1)}>{pos === order.length - 1 ? "Finish" : "Next card"}</button>
            )}
            {card && !showAll && summing && (
              <button type="button" className="sc-big go" onClick={() => go(pos + 1)}>See how you did</button>
            )}
            {card && !showAll && !summing && !answerShown && (
              <button type="button" className="sc-big go" onClick={() => setOpen(true)}>Show the answer <kbd>Space</kbd></button>
            )}
            {card && !showAll && !summing && answerShown && (
              <>
                <button type="button" className="sc-big notyet" onClick={() => mark("notyet")}>Not yet <kbd>1</kbd></button>
                <button type="button" className="sc-big knew" onClick={() => mark("knew")}>Knew it <kbd>2</kbd></button>
              </>
            )}
            {atEnd && missedCount > 0 && (
              <button type="button" className="sc-big go" onClick={() => startOver(true)}>Go over the {missedCount} I missed</button>
            )}
            {atEnd && <button type="button" className="sc-big plain" onClick={() => startOver(false)}>Start again</button>}
          </div>

          <div className="sc-spine">
            <Spine deck={deck} current={current} marks={marks} svgRef={spineRef} onHover={setHover} onPick={jump} />
            <div className="sc-dots" role="group" aria-label="Cards">
              {deck.cards.map((c, i) => i > 0 && (
                <button key={c.id} type="button" aria-label={c.title} aria-current={i === current ? "true" : undefined}
                  className={["sc-dot", c.kind === "branch" ? "leafy" : "", i === current ? "on" : "", marks[c.id] ?? ""].join(" ").trim()}
                  onClick={() => jump(i)} />
              ))}
            </div>
            <p className="sc-label">{hover !== null ? deck.cards[hover]!.title : card ? card.title : atEnd ? "Round done" : "Start when you're ready"}</p>
            <p className="sc-hint">
              <span className="sc-hint-wide">Space: show the answer · 1: Not yet · 2: Knew it · ← →: move without marking · Esc: close</span>
              <span className="sc-hint-phone">Swipe to move without marking</span>
            </p>
          </div>

          {/* Every card with its answer: what Print shows, and what Download saves. Hidden on screen. */}
          <div className="sc-stage sc-reel" ref={reelRef} aria-hidden="true" aria-roledescription="carousel" aria-label={`${title}: study cards`}>
            <button type="button" className="sc-nav sc-prev" aria-label="Previous card">‹</button>
            <button type="button" className="sc-nav sc-next" aria-label="Next card">›</button>
            {deck.cards.map((c, i) => (
              <section key={c.id} className={`sc-card sc-${c.kind}`} data-d={Math.min(2, i)} role="group" aria-roledescription="card"
                aria-label={`${i + 1} of ${deck.cards.length}: ${c.title}`}>
                <div className="sc-inner">
                  {c.kind === "cover" ? <CoverInner deck={deck} card={c} /> : <CardInner card={c} open reveal={false} />}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

function Cover(props: { deck: Deck; cards: number; carryOn: number | null; onCarryOn: (k: number) => void }) {
  const c = props.deck.cards[0]!;
  const min = minutesFor(props.cards);
  return (
    <section className="sc-card sc-cover" aria-label={c.title}>
      <div className="sc-inner">
        <CoverInner deck={props.deck} card={c} />
        <p className="sc-meta">{props.cards} {props.cards === 1 ? "card" : "cards"}, about {min} {min === 1 ? "minute" : "minutes"}</p>
        {props.carryOn !== null && (
          <p className="sc-carry">
            Last time you stopped at card {props.carryOn + 1}.{" "}
            <button type="button" className="sc-link" onClick={() => props.onCarryOn(props.carryOn!)}>Carry on from card {props.carryOn + 1}</button>
          </p>
        )}
      </div>
    </section>
  );
}

function CoverInner(props: { deck: Deck; card: StudyCard }) {
  const c = props.card;
  return (
    <>
      {props.deck.emoji && <div className="sc-emoji" aria-hidden="true">{props.deck.emoji}</div>}
      <h2>{c.title}</h2>
      <p className="sc-meta">{c.label}</p>
      {c.lead.map((p) => <p key={p} className="sc-p">{p}</p>)}
    </>
  );
}

function CardView(props: { card: StudyCard; open: boolean; reveal: boolean; onReveal: () => void }) {
  const { card: c } = props;
  return (
    <section
      className={`sc-card sc-${c.kind}${props.open ? "" : " closed"}`}
      aria-label={c.title}
      onClick={(e) => {
        if (!props.open && !(e.target instanceof HTMLElement && e.target.closest("button, a, summary"))) props.onReveal();
      }}
    >
      <div className="sc-inner">
        <CardInner card={c} open={props.open} reveal={props.reveal} />
      </div>
    </section>
  );
}

function CardInner(props: { card: StudyCard; open: boolean; reveal: boolean }) {
  const { card: c } = props;
  return (
    <>
      <p className="sc-kind">
        {c.kind === "branch" && <span className="sc-leaf" aria-hidden="true" />}
        <span>{c.kind === "question" ? `Question ${c.number}` : c.label}</span>
        {c.context && <span className="sc-ctx">· {c.context}</span>}
      </p>
      <h2>{c.title}</h2>
      {c.quote && <p className="sc-quote">From “<mark>{c.quote}</mark>”</p>}
      {!props.open && <p className="sc-hint-card">Say the answer in your head, then show it.</p>}
      {props.open && (
        <div className={props.reveal ? "sc-body sc-back shown" : "sc-body sc-back"}>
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
              <div className="sc-answer"><AnswerText text={c.full} drawDiagrams listSources /></div>
            </details>
          )}
          <div className="sc-foot">
            {c.tags.map((t) => <span key={t} className="sc-tag">{t}</span>)}
            {c.branchCount ? (
              <span className="sc-branches"><span className="sc-leaf" aria-hidden="true" />
                {c.branchCount === 1 ? "1 branch from this answer" : `${c.branchCount} branches from this answer`}</span>
            ) : null}
            <span className="sc-from">{c.source}</span>
          </div>
        </div>
      )}
    </>
  );
}

function EndCard(props: { deck: Deck; order: number[]; marks: Record<string, Mark> }) {
  const marked = props.order.map((i) => props.deck.cards[i]!).filter((c) => c.kind !== "learned");
  const knew = marked.filter((c) => props.marks[c.id] === "knew").length;
  const missed = marked.filter((c) => props.marks[c.id] === "notyet");
  const skipped = marked.length - knew - missed.length;
  return (
    <section className="sc-card sc-end" aria-label="This round">
      <div className="sc-inner">
        <p className="sc-kind">This round</p>
        <p className="sc-score">You knew {knew} of {marked.length}</p>
        <p className="sc-meta">
          {missed.length > 0
            ? "Go over these again while they're fresh:"
            : skipped > 0
              ? `${skipped} not marked.`
              : "Every card. The branches you knew count as revised."}
        </p>
        {missed.length > 0 && <ul className="sc-missed">{missed.map((c) => <li key={c.id}>{c.title}</li>)}</ul>}
      </div>
    </section>
  );
}

function Spine(props: {
  deck: Deck;
  current: number;
  marks: Record<string, Mark>;
  onPick: (i: number) => void;
  onHover: (i: number | null) => void;
  svgRef: Ref<SVGSVGElement>;
}) {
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
      {nodes.map((n, i) => {
        const m = props.marks[props.deck.cards[i]!.id];
        return (
          <g key={i} className={`sc-node sc-node-${n.kind}${i === props.current ? " on" : ""}${m ? ` ${m}` : ""}`} tabIndex={0} role="button"
            aria-label={n.label} aria-current={i === props.current ? "true" : undefined}
            onClick={() => props.onPick(i)}
            onMouseEnter={() => props.onHover(i)} onMouseLeave={() => props.onHover(null)}
            onFocus={() => props.onHover(i)} onBlur={() => props.onHover(null)}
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
          </g>
        );
      })}
    </svg>
  );
}
