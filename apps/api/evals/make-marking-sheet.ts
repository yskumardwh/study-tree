import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RETRIEVAL_DIR } from "../src/retrieval/common.ts";

/**
 * R1c (19 Dec 2026): the marking sheet for the teaching suite's judge check. Reads the Sonnet lessons from the running
 * app (free), saves them for the eval (lessons-v1.json), and writes a page to mark each lesson on three questions.
 * Your marks are kept in the browser as you go; "Save marks" downloads marks-v1.json.
 *   tsx evals/make-marking-sheet.ts            (study tree must be running on 127.0.0.1:4310)
 */

const API = process.env.API_URL ?? "http://127.0.0.1:4310";
const WEB = process.env.WEB_URL ?? "http://127.0.0.1:5310";
const OUT = `${RETRIEVAL_DIR}/evals`;
mkdirSync(OUT, { recursive: true });

interface Page { label: string; materialId: string; pdfPage: number }
interface Lesson { id: string; title: string; conversationId: string; messageId: string; content: string; pages: Page[]; marks: number }

const get = async <T>(path: string): Promise<T> => {
  const res = await fetch(API + path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
};

const list = await get<{ conversations?: { id: string; subjectId?: string | null }[] } | { id: string; subjectId?: string | null }[]>("/api/conversations");
const chats = (Array.isArray(list) ? list : (list.conversations ?? [])).filter((c) => c.subjectId);
const lessons: Lesson[] = [];
for (const c of chats) {
  const d = await get<{ conversation: { title: string }; messages: { id: string; role: string; content: string; contextInfo?: { book?: { how: string; tier: string; pages: Page[] }; answerCheck?: { marks?: unknown[] } } }[] }>(`/api/conversations/${c.id}`);
  for (const m of d.messages) {
    const book = m.contextInfo?.book;
    if (m.role !== "assistant" || !book || book.how !== "topic" || book.tier !== "main") continue;
    lessons.push({
      id: `L${String(lessons.length + 1).padStart(2, "0")}`, title: d.conversation.title, conversationId: c.id, messageId: m.id,
      content: m.content, pages: book.pages.map(({ label, materialId, pdfPage }) => ({ label, materialId, pdfPage })),
      marks: m.contextInfo?.answerCheck?.marks?.length ?? 0,
    });
  }
}
writeFileSync(`${OUT}/lessons-v1.json`, JSON.stringify(lessons, null, 1));

// The markdown reader the web app uses (pnpm keeps it here); without it the lessons show as plain text.
const MARKED = fileURLToPath(new URL("../../../node_modules/.pnpm/marked@16.4.2/node_modules/marked/lib/marked.umd.js", import.meta.url));
const markedJs = existsSync(MARKED) ? readFileSync(MARKED, "utf8") : "window.marked = { parse: (s) => \"<pre>\" + s.replace(/</g, \"&lt;\") + \"</pre>\" };";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const QUESTIONS = [
  { key: "correct", text: "Correct to your book?", options: ["yes", "mostly", "no"] },
  { key: "clear", text: "Clear for a first-year student?", options: ["yes", "mostly", "no"] },
  { key: "outside", text: "Anything from outside your book that is NOT marked \"Not in your material\"?", options: ["none", "a little", "a lot"] },
];

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Mark 10 lessons</title>
<style>
body { font: 16px/1.55 system-ui, sans-serif; margin: 0; background: #f6f5f1; color: #1d2622; }
main { max-width: 860px; margin: 0 auto; padding: 24px 20px 120px; }
h1 { font-size: 26px; margin: 0 0 6px; }
.intro { color: #4a5550; margin: 0 0 24px; }
.lesson { background: #fff; border: 1px solid #dcdcd4; border-radius: 12px; margin: 0 0 22px; padding: 18px 20px; }
.lesson h2 { margin: 0 0 4px; font-size: 20px; }
.meta { color: #5d6863; font-size: 14px; margin: 0 0 10px; }
.meta a { color: #0f6b5c; margin-right: 10px; }
details { margin: 8px 0 14px; }
summary { cursor: pointer; color: #0f6b5c; font-weight: 600; }
.text { border-left: 3px solid #cfe3dd; padding: 4px 0 4px 14px; margin-top: 8px; }
.text pre { white-space: pre-wrap; background: #f3f3ef; padding: 8px; border-radius: 6px; }
.text table { border-collapse: collapse; } .text td, .text th { border: 1px solid #ddd; padding: 4px 8px; }
fieldset { border: 0; margin: 10px 0; padding: 0; }
legend { font-weight: 600; margin-bottom: 4px; }
label { margin-right: 14px; white-space: nowrap; }
textarea { width: 100%; min-height: 44px; font: inherit; border: 1px solid #ccc; border-radius: 8px; padding: 6px; box-sizing: border-box; }
.bar { position: fixed; left: 0; right: 0; bottom: 0; background: #12312b; color: #fff; padding: 12px 20px; display: flex; gap: 16px; align-items: center; justify-content: center; }
.bar button { font: 600 16px system-ui; padding: 8px 18px; border-radius: 999px; border: 0; background: #ffd34d; color: #1d2622; cursor: pointer; }
.done { outline: 2px solid #2e9b83; }
</style></head><body><main>
<h1>Mark 10 lessons</h1>
<p class="intro">Read each lesson (open its book pages if you need to check something), then answer the three questions.
About 1 to 2 minutes a lesson. Your marks are kept in this browser as you go. When all 10 are marked, press <b>Save marks</b>:
it downloads <code>marks-v1.json</code> to your Downloads folder. The book page links work while study tree is running.</p>
${lessons
  .map(
    (l) => `<section class="lesson" id="${l.id}">
  <h2>${l.id}. ${esc(l.title)}</h2>
  <p class="meta">Pages sent: ${l.pages.map((p) => `<a href="${WEB}/api/materials/${p.materialId}/file#page=${p.pdfPage}" target="_blank" rel="noopener">${esc(p.label)}</a>`).join("")}
  ${l.marks ? `<br>The app's answer check marked ${l.marks} sentence${l.marks === 1 ? "" : "s"} (judge the lesson yourself; don't go by these).` : ""}</p>
  <details open><summary>The lesson</summary><div class="text" data-md="${encodeURIComponent(l.content)}"></div></details>
  ${QUESTIONS.map((q) => `<fieldset><legend>${esc(q.text)}</legend>${q.options.map((o) => `<label><input type="radio" name="${l.id}-${q.key}" value="${o}"> ${o}</label>`).join("")}</fieldset>`).join("\n  ")}
  <fieldset><legend>Note (optional)</legend><textarea name="${l.id}-note" placeholder="Anything wrong, missing or confusing?"></textarea></fieldset>
</section>`,
  )
  .join("\n")}
</main>
<div class="bar"><span id="count"></span><button type="button" id="save">Save marks</button></div>
<script>${markedJs}</script>
<script>
const IDS = ${JSON.stringify(lessons.map((l) => l.id))};
const KEYS = ${JSON.stringify(QUESTIONS.map((q) => q.key))};
const STORE = "study-tree-marks-v1";
document.querySelectorAll("[data-md]").forEach((el) => { el.innerHTML = marked.parse(decodeURIComponent(el.dataset.md)); });
const saved = JSON.parse(localStorage.getItem(STORE) || "{}");
for (const [name, value] of Object.entries(saved)) {
  const radio = document.querySelector('input[name="' + name + '"][value="' + value + '"]');
  if (radio) radio.checked = true;
  const area = document.querySelector('textarea[name="' + name + '"]');
  if (area) area.value = value;
}
function collect() {
  const marks = {};
  for (const id of IDS) {
    const m = {};
    for (const k of KEYS) m[k] = document.querySelector('input[name="' + id + "-" + k + '"]:checked')?.value ?? null;
    m.note = document.querySelector('textarea[name="' + id + '-note"]').value.trim();
    marks[id] = m;
  }
  return marks;
}
function update() {
  const marks = collect();
  const flat = {};
  let done = 0;
  for (const id of IDS) {
    for (const k of KEYS) if (marks[id][k]) flat[id + "-" + k] = marks[id][k];
    if (marks[id].note) flat[id + "-note"] = marks[id].note;
    const complete = KEYS.every((k) => marks[id][k]);
    if (complete) done++;
    document.getElementById(id).classList.toggle("done", complete);
  }
  localStorage.setItem(STORE, JSON.stringify(flat));
  document.getElementById("count").textContent = done + " of " + IDS.length + " lessons marked";
}
document.addEventListener("change", update);
document.addEventListener("input", update);
document.getElementById("save").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify({ version: "v1", savedAt: new Date().toISOString(), marks: collect() }, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "marks-v1.json";
  a.click();
});
update();
</script></body></html>`;
writeFileSync(`${OUT}/marking-sheet.html`, html);
console.log(`${lessons.length} lessons. Sheet: ${OUT}/marking-sheet.html`);
for (const l of lessons) console.log(`${l.id} ${l.title} (${l.content.length} chars, ${l.pages.length} pages, ${l.marks} check marks)`);
