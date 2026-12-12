import { useEffect, useId, useRef, useState } from "react";
import { diagramNeedsRoom, useBleed } from "./bleed.ts";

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

type State = { kind: "drawing" } | { kind: "drawn"; svg: string } | { kind: "failed"; load: boolean };

export function Diagram({ code }: { code: string }) {
  const id = `diagram-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [state, setState] = useState<State>({ kind: "drawing" });
  const [showText, setShowText] = useState(false);
  const [tries, setTries] = useState(0);
  const bigRef = useRef<HTMLDialogElement | null>(null);
  const [bleedRef, wide] = useBleed<HTMLElement>(diagramNeedsRoom);

  useEffect(() => {
    let live = true;
    setState({ kind: "drawing" });
    drawWithRetry(id, code, () => live)
      .then((svg) => live && setState({ kind: "drawn", svg }))
      .catch((err: unknown) => {
        document.getElementById(id)?.remove(); // Mermaid can leave a half-drawn element behind
        if (live) setState({ kind: "failed", load: err instanceof LoadFailed });
      });
    return () => {
      live = false;
    };
  }, [id, code, tries]);

  return (
    <figure className={wide ? "diagram bleed" : "diagram"} data-no-anchor="" ref={bleedRef}>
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
