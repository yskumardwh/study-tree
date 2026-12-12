import { useEffect, useId, useRef, useState } from "react";

/**
 * Item 13 (UX review 10 Dec): Claude writes a diagram as Mermaid text; this draws it.
 * Mermaid is large, so it loads only the first time an answer has a diagram.
 * Strict mode: no scripts, links or HTML in labels. A diagram Mermaid can't read shows as text, with a note.
 */
type MermaidApi = typeof import("mermaid").default;

let loader: Promise<MermaidApi> | null = null;
function loadMermaid(): Promise<MermaidApi> {
  loader ??= import("mermaid").then(({ default: mermaid }) => {
    const css = getComputedStyle(document.documentElement);
    const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: token("--font-read", "Georgia, serif"),
      flowchart: { htmlLabels: false },
      // 12 Dec: the name boxes only at the top; a second row at the bottom read like an unfinished copy.
      sequence: { mirrorActors: false },
      // The sketch look (12 Dec) draws the same strokes every time.
      handDrawnSeed: 1,
      themeVariables: {
        fontSize: "14px",
        primaryColor: token("--paper", "#f7f6f1"),
        primaryBorderColor: token("--line-strong", "#cfccc2"),
        primaryTextColor: token("--ink", "#22272e"),
        lineColor: token("--muted", "#6b7079"),
        secondaryColor: token("--side", "#efede6"),
        tertiaryColor: token("--card", "#ffffff"),
      },
    });
    return mermaid;
  });
  // A failed load is forgotten, so the next try loads Mermaid afresh (12 Dec: the dev server can miss a file when busy).
  loader.catch(() => {
    loader = null;
  });
  return loader;
}

/** The diagram tool (or one of its parts) didn't load, as opposed to a mistake in the diagram. */
export class LoadFailed extends Error {}

const LOAD_ERROR = /dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch|ChunkLoadError|NetworkError/i;
const isLoadError = (e: unknown) => LOAD_ERROR.test(e instanceof Error ? e.message : String(e));
/** Waits before each new try when loading fails. */
const RETRY_MS = [800, 2000];
const pause = (ms: number) => new Promise((done) => window.setTimeout(done, ms));

// Mermaid draws one diagram at a time.
let queue: Promise<unknown> = Promise.resolve();
function draw(id: string, code: string): Promise<string> {
  const job = queue.then(async () => {
    const mermaid = await loadMermaid();
    try {
      await mermaid.parse(code); // throws on a mistake, before anything is drawn
      const { svg } = await mermaid.render(id, code);
      return svg;
    } catch (err) {
      throw isLoadError(err) ? new LoadFailed(String(err)) : err;
    } finally {
      // Mermaid draws in a hidden helper box at the end of the page; one left behind stretched the page.
      document.getElementById(`d${id}`)?.remove();
      document.querySelectorAll(`body > #${CSS.escape(id)}`).forEach((el) => el.remove());
    }
  });
  queue = job.catch(() => undefined);
  return job;
}

/** Draws; when the tool didn't load, tries again after a pause (twice), then gives up with LoadFailed. */
async function drawWithRetry(id: string, code: string, live: () => boolean): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await draw(id, code);
    } catch (err) {
      const wait = RETRY_MS[attempt];
      if (!(err instanceof LoadFailed) || wait === undefined || !live()) throw err;
      await pause(wait);
    }
  }
}

/** Words in a drawn diagram below this size on screen are hard to read (design review 2.4). */
const MIN_WORDS_PX = 12;
const SIDEWAYS = /^(\s*(?:flowchart|graph)\s+)(LR|RL)\b/m;

/** 12 Dec: a left-to-right flowchart that would shrink its words below 12 px is drawn top-to-bottom instead. */
export function tooSmallSideways(code: string, svg: SVGSVGElement, roomPx: number): boolean {
  if (!SIDEWAYS.test(code)) return false;
  const width = svg.viewBox?.baseVal?.width ?? 0;
  if (!width || !roomPx) return false;
  const label = svg.querySelector(".nodeLabel, text");
  const fontPx = label ? parseFloat(getComputedStyle(label).fontSize) || 14 : 14;
  return fontPx * Math.min(1, roomPx / width) < MIN_WORDS_PX;
}

export const topToBottom = (code: string) => code.replace(SIDEWAYS, "$1TD");

/** 12 Dec: sequence diagrams and timelines print double quotes as written, so they are taken out before drawing. */
/** Sketch look (12 Dec): Mermaid's own hand-drawn style, for the diagram kinds it supports. */
export type Look = "sketch" | "clean";
const LOOK_KEY = "study-tree:diagram-look";
const LOOK_EVENT = "study-tree:diagram-look";
const SKETCHABLE = /^\s*(flowchart|graph|stateDiagram(-v2)?)\b/;
export const canSketch = (code: string) => SKETCHABLE.test(code);
function readLook(): Look {
  try {
    return localStorage.getItem(LOOK_KEY) === "clean" ? "clean" : "sketch";
  } catch {
    return "sketch";
  }
}
function saveLook(look: Look) {
  try {
    localStorage.setItem(LOOK_KEY, look);
  } catch {
    // Storage blocked: the choice lasts until the page closes.
  }
  window.dispatchEvent(new CustomEvent(LOOK_EVENT));
}
/** The choice is shared by every diagram on the page. */
function useLook(): [Look, (l: Look) => void] {
  const [look, setLook] = useState<Look>(readLook);
  useEffect(() => {
    const sync = () => setLook(readLook());
    window.addEventListener(LOOK_EVENT, sync);
    return () => window.removeEventListener(LOOK_EVENT, sync);
  }, []);
  return [look, saveLook];
}
export const withLook = (code: string, look: Look) =>
  look === "sketch" && canSketch(code) && !/^\s*---/.test(code) ? `---\nconfig:\n  look: handDrawn\n---\n${code}` : code;

export const withoutQuotes = (code: string) =>
  /^\s*(sequenceDiagram|timeline)\b/.test(code) ? code.replace(/"([^"\n]*)"/g, "$1") : code;

type State = { kind: "drawing" } | { kind: "drawn"; svg: string } | { kind: "failed"; load: boolean };

export function Diagram({ code }: { code: string }) {
  const id = `diagram-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [state, setState] = useState<State>({ kind: "drawing" });
  const [vertical, setVertical] = useState(false);
  const [look, setLook] = useLook();
  const drawCode = withLook(withoutQuotes(vertical ? topToBottom(code) : code), look);
  const [showText, setShowText] = useState(false);
  const [tries, setTries] = useState(0);
  const drawCount = useRef(0);
  const bigRef = useRef<HTMLDialogElement | null>(null);
  // 12 Dec: a diagram always stays in the text column (no spreading into the margin).
  const figRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let live = true;
    setState({ kind: "drawing" });
    // Each drawing gets its own name: re-using the name of the picture on screen made Mermaid draw a broken copy (12 Dec).
    drawWithRetry(`${id}r${++drawCount.current}`, drawCode, () => live)
      .then((svg) => live && setState({ kind: "drawn", svg }))
      .catch((err: unknown) => {
        document.querySelectorAll(`[id^="${id}r"]`).forEach((el) => { if (!el.closest(".diagram-svg, .diagram-big-svg")) el.remove(); }); // Mermaid can leave a half-drawn element behind
        if (live) setState({ kind: "failed", load: err instanceof LoadFailed });
      });
    return () => {
      live = false;
    };
  }, [id, drawCode, tries]);

  // After drawing: if a sideways flowchart's words would be too small in the room it has, draw it top-to-bottom.
  useEffect(() => {
    if (state.kind !== "drawn" || vertical) return;
    const frame = requestAnimationFrame(() => {
      const fig = figRef.current;
      const svg = fig?.querySelector<SVGSVGElement>(".diagram-svg svg");
      if (fig && svg && tooSmallSideways(code, svg, fig.clientWidth - 24)) setVertical(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [state, vertical, code]);

  return (
    <figure className="diagram" data-no-anchor="" ref={figRef}>
      {state.kind === "drawing" && <p className="diagram-wait">Drawing the diagram…</p>}
      {state.kind === "failed" && (
        <>
          {state.load ? (
            <p className="diagram-error">
              Couldn't load the diagram tool.{" "}
              <button type="button" className="diagram-retry" onClick={() => setTries((n) => n + 1)}>Try again</button>
            </p>
          ) : (
            <p className="diagram-error">Couldn't draw this diagram. Here is its text.</p>
          )}
          <pre className="diagram-text">{code}</pre>
        </>
      )}
      {state.kind === "drawn" && (
        <>
          <div className="diagram-svg" role="img" aria-label="Diagram" dangerouslySetInnerHTML={{ __html: state.svg }} />
          {showText && <pre className="diagram-text">{code}</pre>}
          <div className="diagram-tools">
            <button type="button" onClick={() => bigRef.current?.showModal()}>See bigger</button>
            <button type="button" aria-pressed={showText} onClick={() => setShowText((v) => !v)}>
              {showText ? "Hide text" : "Show as text"}
            </button>
            {canSketch(code) && (
              <button type="button" onClick={() => setLook(look === "sketch" ? "clean" : "sketch")}>
                {look === "sketch" ? "Clean look" : "Sketch look"}
              </button>
            )}
          </div>
          {/* Screen readers get the diagram's own text. */}
          {!showText && <pre className="sr-only">{code}</pre>}
          <dialog ref={bigRef} className="diagram-big" aria-label="Diagram, bigger" onClick={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.close(); // click outside the picture closes it
          }}>
            <div className="diagram-big-svg" dangerouslySetInnerHTML={{ __html: state.svg }} />
            <form method="dialog">
              <button type="submit">Close</button>
            </form>
          </dialog>
        </>
      )}
    </figure>
  );
}
