import { writeFileSync } from "node:fs";
import { EVAL_DIR } from "../src/retrieval/bench.ts";
import { linkSentence } from "../src/subject-map.ts";
import { benchTopics, readMaps } from "./subject-map-bench.ts";

/**
 * R5 step 1: the marking sheet for the computer science topic maps. Every idea and every link Sonnet pulled out,
 * kept or dropped; the check's verdict is not shown, so your marks are your own. Marks stay in the browser as you
 * go; "Save marks" downloads map-marks-v1.json (put it in data/retrieval-set/evals).
 *   npx tsx evals/make-map-sheet.ts
 */

const WEB = process.env.WEB_URL ?? "http://127.0.0.1:5310";
/** The book in the app's Computer Science subject, for the page links. */
const CS_MATERIAL = process.env.CS_MATERIAL ?? "08590354-2dc1-4a4c-9f4f-222512019596";

const maps = readMaps();
const topics = benchTopics().filter((t) => t.subject === "cs" && maps[t.id]);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pdfOf = (label: string) => topics.flatMap((t) => t.pages).find((p) => p.label === label)?.pdfPage;
const pageLink = (label: string) => {
  const p = pdfOf(label);
  return p ? `<a href="${WEB}/api/materials/${CS_MATERIAL}/file#page=${p}" target="_blank" rel="noopener">${esc(label)}</a>` : esc(label);
};

const IDEA = ["main idea", "minor idea", "wrong"];
const LINK = ["right", "right, not important", "wrong"];
const items: { key: string; kind: "idea" | "link" }[] = [];

const sections = topics.map((t) => {
  const m = maps[t.id]!;
  const ideas = m.ideas.map((i, k) => {
    const key = `${t.id}-i${k + 1}`;
    items.push({ key, kind: "idea" });
    return `<div class="item" id="${key}"><b>${esc(i.name)}</b>: ${esc(i.meaning)} <span class="pg">${pageLink(i.page)}</span>
      <div class="opts">${IDEA.map((o) => `<label><input type="radio" name="${key}" value="${o}"> ${o}</label>`).join("")}</div></div>`;
  });
  const links = m.links.map((l, k) => {
    const key = `${t.id}-l${k + 1}`;
    items.push({ key, kind: "link" });
    return `<div class="item" id="${key}"><b>${esc(linkSentence(l))}</b>
      <div class="bw">Book: “${esc(l.bookWords)}” <span class="pg">${pageLink(l.page)}</span></div>
      <div class="opts">${LINK.map((o) => `<label><input type="radio" name="${key}" value="${o}"> ${o}</label>`).join("")}</div></div>`;
  });
  return `<section><h2>${t.id}. ${esc(t.title)}</h2>
  <h3>Ideas (${m.ideas.length}): is each one of the topic's main ideas?</h3>${ideas.join("\n")}
  <h3>Links (${m.links.length}): is each one true, by the book, and worth a student knowing?</h3>${links.join("\n")}</section>`;
});

const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Mark the topic maps</title><style>
body { font: 16px/1.5 system-ui, sans-serif; background: #f7f7f3; color: #1d2622; margin: 0; padding: 24px 20px 90px; }
main { max-width: 860px; margin: 0 auto; }
h1 { font-size: 26px; margin: 0 0 6px; } .intro { color: #4a5550; }
section { background: #fff; border: 1px solid #dcdcd4; border-radius: 12px; margin: 0 0 22px; padding: 16px 20px; }
h2 { margin: 0 0 6px; font-size: 20px; } h3 { font-size: 15px; color: #0f6b5c; margin: 16px 0 6px; }
.item { padding: 8px 10px; border-radius: 8px; margin: 4px 0; } .item.done { background: #eef7f4; }
.bw { color: #4a5550; font-size: 14px; } .pg a, .pg { color: #0f6b5c; font-size: 13px; margin-left: 6px; }
.opts label { margin-right: 14px; white-space: nowrap; font-size: 14px; }
.bar { position: fixed; left: 0; right: 0; bottom: 0; background: #12312b; color: #fff; padding: 12px 20px; display: flex; gap: 16px; align-items: center; justify-content: center; }
.bar button { font: 600 16px system-ui; padding: 8px 18px; border-radius: 999px; border: 0; background: #ffd34d; color: #1d2622; cursor: pointer; }
</style></head><body><main>
<h1>Mark the topic maps</h1>
<p class="intro">Four topics from chapter 9 of <i>Introduction to Computer Science</i>. For each <b>idea</b>: is it one of the
topic's main ideas, a minor one, or wrong? For each <b>link</b>: is the sentence true by the book (the book's words are
under it) and worth a student knowing? Judge by your own knowledge and the book; the app's own check is hidden. About
15 to 20 minutes. Marks are kept in this browser; press <b>Save marks</b> at the end to download <code>map-marks-v1.json</code>.
Page links work while study tree is running.</p>
${sections.join("\n")}
</main>
<div class="bar"><span id="count"></span><button type="button" id="save">Save marks</button></div>
<script>
const KEYS = ${JSON.stringify(items.map((i) => i.key))};
const STORE = "study-tree-map-marks-v1";
const saved = JSON.parse(localStorage.getItem(STORE) || "{}");
for (const [k, v] of Object.entries(saved)) { const r = document.querySelector('input[name="' + k + '"][value="' + v + '"]'); if (r) r.checked = true; }
function collect() { const m = {}; for (const k of KEYS) m[k] = document.querySelector('input[name="' + k + '"]:checked')?.value ?? null; return m; }
function update() {
  const m = collect(); let done = 0;
  for (const k of KEYS) { document.getElementById(k).classList.toggle("done", !!m[k]); if (m[k]) done++; }
  localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(Object.entries(m).filter(([, v]) => v))));
  document.getElementById("count").textContent = done + " of " + KEYS.length + " marked";
}
document.addEventListener("change", update);
document.getElementById("save").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify({ version: "v1", savedAt: new Date().toISOString(), marks: collect() }, null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "map-marks-v1.json"; a.click();
});
update();
</script></body></html>`;

writeFileSync(`${EVAL_DIR}/map-marking-sheet.html`, html);
console.log(`${topics.length} topics, ${items.filter((i) => i.kind === "idea").length} ideas, ${items.filter((i) => i.kind === "link").length} links. Sheet: ${EVAL_DIR}/map-marking-sheet.html`);
