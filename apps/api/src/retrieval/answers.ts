import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PAGE_CHARS, SEARCH_PAGES, SEARCH_SHARE, pageLabel, withBook, type BookPage } from "../book.ts";
import { SYSTEM_PROMPT } from "../context.ts";
import { createProvider } from "../provider.ts";
import { EXTRA_WEIGHT, PageIndex } from "../search.ts";
import { RETRIEVAL_DIR, readBookPages, readPage, readSet, type Question } from "./common.ts";
import { CHECK_VERSION, layer1, layer2, mutate, type Issue, type Layer2Result, type SentPage } from "../answer-check.ts";
import { loadVectors } from "./vector-store.ts";
import { topK } from "./vectors.ts";

/**
 * Answer check on real answers (RAG learning, Step 5).
 *   tsx --env-file-if-exists=../../.env src/retrieval/answers.ts            free: Layer 1 on saved answers (or fake ones)
 *   tsx --env-file-if-exists=../../.env src/retrieval/answers.ts --yes      buys what's missing: answers, Haiku checks
 *
 * 1. Picks 20 answerable questions (seeded, so the same each run) and the 4 not-in-the-book ones.
 * 2. Answers each as the app does today: the pages from today's search (B), the book rules, on the fast model.
 * 3. Layer 1 (free rules) and Layer 2 (Haiku) check each answer.
 * 4. Plants one mistake of each kind in each answer and checks again: how many does each layer catch?
 * Answers and checks are saved, so a rerun pays only for what's new.
 */
const args = process.argv.slice(2);
const paid = args.includes("--yes");
const set = readSet();
const ANSWERS_FILE = `${RETRIEVAL_DIR}/answers-v1.json`;
/** One file per version of the check's prompt and schema, so a changed check is bought afresh and the old results stay. */
const CHECKS_FILE = `${RETRIEVAL_DIR}/answer-checks-${CHECK_VERSION}.json`;
/** Step 1's "not in the book" signal: weak if meaning similarity is low and no page is a strong word match. */
const WEAK_SIMILARITY = 0.45;
const WEAK_WORDS = 15;
const PRICE: Record<string, [number, number]> = { "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10] };
let spent = 0;
const cost = (model: string | null, i: number, o: number): number => {
  const p = (model ? PRICE[model] : undefined) ?? [0, 0];
  const c = (i * p[0] + o * p[1]) / 1e6;
  spent += c;
  return c;
};

// ---------- Which questions ----------

let seed = 20261219;
const rand = (): number => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const answerable = set.questions.filter((q) => q.groups.length);
const picked: Question[] = [];
const pool = [...answerable];
while (picked.length < 20) picked.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]!);
picked.sort((a, b) => a.id.localeCompare(b.id));
const questions = [...picked, ...set.questions.filter((q) => !q.groups.length)];

// ---------- The pages today's app would send ----------

const terms = JSON.parse(readFileSync(`${RETRIEVAL_DIR}/terms-v1.json`, "utf8")) as Record<string, { terms: string[] }>;
const books = ["anatomy", "biology"];
const pageInfo = new Map<string, { book: string; pdfPage: number; printed: number | null }>();
const teaching: Record<string, { materialId: string; pdfPage: number; text: string }[]> = {};
for (const b of books) {
  teaching[b] = [];
  for (const p of readBookPages(b).pages) {
    if (p.practice) continue;
    pageInfo.set(`${b}:${p.pdfPage}`, { book: b, pdfPage: p.pdfPage, printed: p.printed });
    teaching[b]!.push({ materialId: b, pdfPage: p.pdfPage, text: readPage(b, p.pdfPage) });
  }
}
teaching.both = [...teaching.anatomy!, ...teaching.biology!];
const indexes = new Map<string, PageIndex>();
const indexFor = (scope: string): PageIndex => {
  if (!indexes.has(scope)) indexes.set(scope, new PageIndex(teaching[scope]!));
  return indexes.get(scope)!;
};
const vectors: Record<string, { item: string; vector: Float32Array }[]> = {};
for (const b of books) {
  const s = loadVectors(b, "voyage-4", 1024);
  vectors[b] = s.refs.map((r, i) => ({ item: r, vector: s.vectors[i]! }));
}
vectors.both = [...vectors.anatomy!, ...vectors.biology!];
const qv = loadVectors("questions-v1", "voyage-4", 1024);

function pagesFor(q: Question): { sent: SentPage[]; book: BookPage[]; refs: string[]; bestWords: number; bestSimilarity: number } {
  const hits = indexFor(q.book).search(q.q, (terms[q.id]?.terms ?? []).join(", "), SEARCH_PAGES, EXTRA_WEIGHT);
  const best = hits[0]?.score ?? 0;
  const kept = hits.filter((h) => h.score >= best * SEARCH_SHARE);
  const refs = kept.map((h) => `${h.page.materialId}:${h.page.pdfPage}`);
  const book: BookPage[] = refs.map((ref) => {
    const info = pageInfo.get(ref)!;
    const title = set.books[info.book]!.title;
    return {
      label: pageLabel(title, info.pdfPage, info.printed), materialId: info.book, pdfPage: info.pdfPage, printedPage: info.printed,
      bookName: title, text: readPage(info.book, info.pdfPage),
    };
  });
  // What Claude sees: each page cut to PAGE_CHARS, as withBook does. The check reads the same text.
  const sent = book.map((p) => ({ label: p.label, text: p.text.slice(0, PAGE_CHARS).trim() }));
  const v = qv.vectors[qv.refs.indexOf(q.id)];
  const bestSimilarity = v ? (topK(v, vectors[q.book]!, 1)[0]?.score ?? 0) : 1;
  return { sent, book, refs, bestWords: best, bestSimilarity };
}

// ---------- Answers, saved once ----------

interface Saved { id: string; q: string; refs: string[]; answer: string; model: string | null; inputTokens: number; outputTokens: number }
const savedAnswers: Record<string, Saved> = existsSync(ANSWERS_FILE) ? JSON.parse(readFileSync(ANSWERS_FILE, "utf8")) : {};
const todo = questions.filter((q) => !savedAnswers[q.id] || savedAnswers[q.id]!.refs.join() !== pagesFor(q).refs.join());
const fakeMode = todo.length > 0 && !paid;
if (fakeMode) console.log(`${todo.length} answers not bought yet: using fake answers built from the pages (free, plumbing only). --yes buys them.`);
else if (todo.length) {
  const provider = await createProvider({ ...process.env, PROVIDER: "claude" });
  for (const q of todo) {
    const { sent, book, refs } = pagesFor(q);
    const system = withBook(SYSTEM_PROMPT, { subject: set.books[q.book]?.title ?? "Anatomy, Physiology and Biology", pages: book });
    const gen = provider.streamAnswer(
      { system, turns: [{ role: "user", content: q.q }], tier: "fast", bookLabels: sent.map((p) => p.label) },
      new AbortController().signal,
    );
    let text = "";
    let r = await gen.next();
    while (!r.done) {
      if (typeof r.value === "string") text += r.value;
      r = await gen.next();
    }
    const done = r.value;
    const inT = done.inputTokens ?? 0;
    const outT = done.outputTokens ?? 0;
    cost(done.model, inT, outT);
    savedAnswers[q.id] = { id: q.id, q: q.q, refs, answer: text, model: done.model, inputTokens: inT, outputTokens: outT };
    writeFileSync(ANSWERS_FILE, JSON.stringify(savedAnswers, null, 1));
    console.log(`answered ${q.id} (${done.model}, ${inT}+${outT} tokens)`);
  }
}

/** Free stand-in: the top page's first two sentences and the next page's first, each cited. */
function fakeAnswer(sent: SentPage[]): string {
  const firstSentences = (t: string, n: number): string =>
    (t.replace(/\s+/g, " ").match(/[A-Z][^.!?]{30,300}[.!?]/g) ?? []).slice(0, n).map((s) => s.replace(/[.!?]$/, "")).map((s) => s).join(". ");
  return sent.slice(0, 2).map((p, i) => `${firstSentences(p.text, i ? 1 : 2)} [${p.label}].`).join(" ");
}

// ---------- Checks ----------

const savedChecks: Record<string, Layer2Result> = existsSync(CHECKS_FILE) ? JSON.parse(readFileSync(CHECKS_FILE, "utf8")) : {};
const client = paid ? new Anthropic() : null;
const key = (answer: string, sent: SentPage[]): string =>
  createHash("sha1").update(answer).update(sent.map((p) => p.label).join("|")).digest("hex");
async function check2(answer: string, sent: SentPage[]): Promise<Layer2Result | null> {
  const k = key(answer, sent);
  if (savedChecks[k]) return savedChecks[k]!;
  if (!client || fakeMode) return null;
  const { sentences } = layer1({ answer, sent, weakMatch: false });
  const r = await layer2(client, sentences, sent);
  cost(r.model, r.inputTokens, r.outputTokens);
  savedChecks[k] = r;
  writeFileSync(CHECKS_FILE, JSON.stringify(savedChecks));
  return r;
}

interface Row { id: string; kind: string; weak: boolean; saysNot: boolean; issues: Issue[]; flagged: { n: number; verdict: string; reason: string; text: string }[]; cited: number; yes: number }
const rows: Row[] = [];
const caught: Record<string, { n: number; l1: number; l2no: number; l2any: number; either: number }> = {};
const date = new Date().toISOString().slice(0, 10);
const out: string[] = [`# Answer check, ${date}`, ""];

for (const q of questions) {
  const { sent, bestWords, bestSimilarity } = pagesFor(q);
  const answer = fakeMode ? fakeAnswer(sent) : savedAnswers[q.id]!.answer;
  const weak = bestSimilarity < WEAK_SIMILARITY && bestWords < WEAK_WORDS;
  const l1 = layer1({ answer, sent, weakMatch: weak });
  const l2 = await check2(answer, sent);
  const text = new Map(l1.sentences.map((s) => [s.n, s.text]));
  const flagged = (l2?.checks ?? []).filter((c) => c.verdict !== "yes").map((c) => ({ ...c, text: text.get(c.n) ?? "?" }));
  rows.push({
    id: q.id, kind: q.kind, weak, saysNot: /not in your material/i.test(answer), issues: l1.issues, flagged,
    cited: l1.sentences.filter((s) => s.labels.length).length, yes: (l2?.checks ?? []).filter((c) => c.verdict === "yes").length,
  });

  // Planted mistakes: is the changed sentence caught?
  for (const m of mutate(answer, sent)) {
    const c = (caught[m.kind] ??= { n: 0, l1: 0, l2no: 0, l2any: 0, either: 0 });
    const ml1 = layer1({ answer: m.answer, sent, weakMatch: false });
    const target = ml1.sentences.find((s) => s.text.includes(m.marker.slice(0, 60)) || m.marker.includes(s.text.slice(0, 60)));
    const byL1 = ml1.issues.some((i) => i.sentence === target?.n);
    const ml2 = await check2(m.answer, sent);
    const v = ml2?.checks.find((x) => x.n === target?.n)?.verdict;
    c.n++;
    if (byL1) c.l1++;
    if (v === "no") c.l2no++;
    if (v === "no" || v === "partly") c.l2any++;
    if (byL1 || v === "no" || v === "partly") c.either++;
  }
}

// ---------- Report ----------

const answered = rows.filter((r) => r.kind !== "Not in the book");
const cited = answered.reduce((n, r) => n + r.cited, 0);
const yes = answered.reduce((n, r) => n + r.yes, 0);
out.push(
  fakeMode ? "**Fake answers (plumbing only): the numbers below mean nothing.**\n" : "",
  `Answers: ${rows.length} (${answered.length} answerable, ${rows.length - answered.length} not in the book). Spend this run: $${spent.toFixed(4)}.`,
  "",
  "## Planted mistakes: what each layer catches",
  "",
  "| Mistake | Planted | Layer 1 | Haiku says no | Haiku says no or partly | Either layer |",
  "| --- | --- | --- | --- | --- | --- |",
  ...Object.entries(caught).map(([k, c]) => `| ${k} | ${c.n} | ${c.l1} | ${c.l2no} | ${c.l2any} | ${c.either} |`),
  "",
  "## The real answers",
  "",
  `**Faithfulness (Haiku):** ${yes} of ${cited} cited sentences fully supported (${cited ? Math.round((100 * yes) / cited) : 0}%).`,
  `**Not in the book:** ${rows.filter((r) => r.kind === "Not in the book").map((r) => `${r.id} weak match ${r.weak ? "yes" : "no"}, says "Not in your material" ${r.saysNot ? "yes" : "no"}`).join("; ")}.`,
  `**Answerable questions marked weak:** ${answered.filter((r) => r.weak).map((r) => r.id).join(", ") || "none"}.`,
  "",
  "| Answer | Kind | Cited sentences | Layer 1 issues | Haiku: not fully supported |",
  "| --- | --- | --- | --- | --- |",
  ...rows.map(
    (r) =>
      `| ${r.id} | ${r.kind} | ${r.cited} | ${r.issues.map((i) => `${i.rule}${i.sentence ? ` (s${i.sentence}: ${i.detail})` : ""}`).join("; ") || "-"} | ${
        r.flagged.map((f) => `s${f.n} ${f.verdict}: ${f.reason.replace(/\|/g, "/")}`).join("<br>") || "-"
      } |`,
  ),
);
mkdirSync(`${RETRIEVAL_DIR}/results`, { recursive: true });
const file = `${RETRIEVAL_DIR}/results/${date}-answer-check${fakeMode ? "-fake" : ""}.md`;
writeFileSync(file, out.join("\n") + "\n");
console.log(Object.entries(caught).map(([k, c]) => `${k}: planted ${c.n}, layer 1 ${c.l1}, haiku no ${c.l2no}, no/partly ${c.l2any}, either ${c.either}`).join("\n"));
console.log(`faithfulness ${yes}/${cited}; spend $${spent.toFixed(4)}; report ${file}`);
