/**
 * Small parts (12 Dec): Save as PDF. The browser's print window opens with only one answer
 * (the learner picks "Save as PDF" there). The answer as drawn on screen is copied into a print-only page:
 * diagrams, charts, tables and maths stay sharp and selectable. No PDF library.
 */
const ROOT_ID = "print-root";

/** Parts of an answer that are controls, not reading: left out of the PDF. */
const CONTROLS = ".code-bar button, .diagram-tools, .diagram-look, .diagram-retry, .diagram-big, .tb-check-foot, .a-tools, .after, .answer-notes, dialog";

export function printAnswer(answer: HTMLElement, question: string | undefined, chatTitle: string | undefined) {
  const body = answer.cloneNode(true) as HTMLElement;
  body.classList.add("answer");
  printElement(body, question?.trim() || chatTitle || "Answer", chatTitle);
}

/** Save as PDF (13 Dec): any part of the app, or a document drawn off-screen, printed on its own. */
export function printElement(content: HTMLElement, title: string, from: string | undefined) {
  document.getElementById(ROOT_ID)?.remove();
  const root = document.createElement("div");
  root.id = ROOT_ID;
  root.className = "print-root";

  const h = document.createElement("h1");
  h.textContent = title;
  root.appendChild(h);

  const body = content;
  body.querySelectorAll(CONTROLS).forEach((el) => el.remove());
  // Ids must stay unique on the page (diagrams keep their own styles by id); the copy is removed after printing.
  body.querySelectorAll("[id]").forEach((el) => {
    if (el.closest("svg")) return; // inside a drawing, ids tie the drawing's own styles together
    el.removeAttribute("id");
  });
  root.appendChild(body);

  const foot = document.createElement("p");
  foot.className = "print-foot";
  const day = new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  foot.textContent = [from, "Study tree", day].filter(Boolean).join(" · ");
  root.appendChild(foot);

  document.body.appendChild(root);
  document.body.classList.add("printing");
  const done = () => {
    document.body.classList.remove("printing");
    root.remove();
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  window.print();
}
