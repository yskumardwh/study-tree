import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AnswerText } from "./AnswerText.tsx";
import { NoteView } from "./NoteView.tsx";
import type { Part, SaveDoc } from "./saveDoc.ts";

/**
 * Save as PDF or Word (13 Dec): the document is drawn off-screen with the app's own answer and note views,
 * so diagrams, charts, tables and maths come out as they look on screen. Waits (up to ~10 s) for drawings.
 * The caller removes the returned element when done.
 */
export async function renderDoc(doc: SaveDoc): Promise<HTMLElement> {
  const host = document.createElement("div");
  host.className = "save-render";
  host.setAttribute("aria-hidden", "true");
  document.body.appendChild(host);
  const root = createRoot(host);
  flushSync(() => root.render(<DocBody doc={doc} />));
  // Diagrams and charts load and draw on their own; wait until none is still drawing.
  for (let i = 0; i < 100 && host.querySelector(".diagram-wait"); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 150));
  const copy = host.firstElementChild!.cloneNode(true) as HTMLElement;
  root.unmount();
  host.remove();
  // The copy stays laid out (off-screen) so pictures can be measured, until the caller removes it.
  copy.classList.add("save-render");
  document.body.appendChild(copy);
  return copy;
}

function DocBody({ doc }: { doc: SaveDoc }) {
  return (
    <div className="save-doc">
      {doc.sub && <p className="save-sub" data-save="sub">{doc.sub}</p>}
      {doc.parts.map((p, i) => <PartView key={i} part={p} />)}
    </div>
  );
}

function PartView({ part: p }: { part: Part }) {
  switch (p.kind) {
    case "h": {
      const H = `h${p.level}` as "h2";
      return <H>{p.text}</H>;
    }
    case "ask":
      return <p className="save-ask" data-save="ask"><b>You asked:</b> {p.text}</p>;
    case "answer":
      return <div className="answer save-answer" data-save="answer"><AnswerText text={p.text} drawDiagrams listSources /></div>;
    case "p":
      return <p>{p.text}</p>;
    case "note":
      return (
        <blockquote className="save-note" data-save="note">
          <p><b>{p.label}</b>{p.quote ? ` on “${p.quote.replace(/\s+/g, " ").trim().slice(0, 120)}”` : ""}</p>
          <p>{p.body}</p>
        </blockquote>
      );
    case "learned":
      return (
        <section className="learned save-learned" data-save="learned">
          <h3>What I learned</h3>
          <NoteView note={p.note} quote={p.quote} />
        </section>
      );
  }
}
