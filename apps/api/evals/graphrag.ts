import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { SEARCH_PAGES } from "../src/book.ts";
import { createProvider } from "../src/provider.ts";
import { EXTRA_WEIGHT, PageIndex } from "../src/search.ts";
import { smartRank } from "../src/smart-search.ts";
import { EVAL_DIR, logSpend, openBench, NotCached, PRICES } from "../src/retrieval/bench.ts";
import { readBookPages, readPage, type Question } from "../src/retrieval/common.ts";
import { loadVectors } from "../src/retrieval/vector-store.ts";
import { searchGrade } from "./grade.ts";
import { readMaps } from "./subject-map-bench.ts";

/**
 * R5 step 3 (20 Dec 2026): does the subject map (the graph) find the pages a linking question needs better than our
 * search (E)? For "how does A affect B" and "compare A and B" questions on the Computer Science book:
 *   E      - the app's search: words with Haiku's textbook terms, Voyage meaning, fused, reranked; up to 4 pages
 *   graph  - find the question's ideas in the map by name (if fewer than 2, add the ideas closest in meaning, up to
 *            3 in all: fixed before any result was seen), then send their pages and the pages of the links that join
 *            them (the shortest path, up to 3 links); up to 4 pages
 *   E+graph - the two taken in turn (graph, E, graph, E…), up to 4 pages
 * Scored like R4: right page first, a right page sent, and a right page for every part sent.
 * The graph is the 4 CS topic maps from step 1 (maps-v1.json), joined where two maps share an idea's name.
 * Proposal: C:\dev\proposals\2026-12-19-study-tree-r5-subject-map.md.
 *
 *   tsx evals/graphrag.ts         free: runs from what is saved; says what is missing
 *   tsx evals/graphrag.ts --yes   buys what is missing (Haiku terms, question vectors, reranks; about $0.01)
 */

export const GRAPH_VERSION = "v1";
const QUESTIONS_FILE = new URL(`./graph-questions-${GRAPH_VERSION}.json`, import.meta.url);
const TERMS_FILE = `${EVAL_DIR}/graph-terms-${GRAPH_VERSION}.json`;
export const RESULTS_FILE = `${EVAL_DIR}/graph-test-${GRAPH_VERSION}.json`;
const MAX_HOPS = 3;

export const readGraphQuestions = (): Question[] => (JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: Question[] }).questions;

// ---------- The graph ----------

export interface Graph {
  /** Idea key (its name, lower case) → its name, meaning and pages. */
  ideas: Map<string, { name: string; meaning: string; refs: string[] }>;
  links: { a: string; b: string; type: string; ref: string | null }[];
}

/** "Introduction to Computer S… p. 481" → "cs:491" (printed + 10); "… PDF p. 12" → "cs:12". */
export function labelRef(label: string, book = "cs", offset = 10): string | null {
  const m = label.match(/(PDF )?p\. (\d+)\]?\s*$/);
  if (!m) return null;
  return `${book}:${m[1] ? Number(m[2]) : Number(m[2]) + offset}`;
}

const key = (name: string) => name.toLowerCase().replace(/[-–]/g, " ").replace(/\s+/g, " ").trim();

type SavedMap = { ideas: { name: string; meaning?: string; page: string }[]; links: { from: string; type: string; to: string; page: string; verdict: string }[] };

/** The topic maps joined into one graph: an idea in two maps is one idea; only links the check supported count. */
export function buildGraph(maps: SavedMap[]): Graph {
  const ideas = new Map<string, { name: string; meaning: string; refs: string[] }>();
  const add = (name: string, label: string | null, meaning = "") => {
    const k = key(name);
    const idea = ideas.get(k) ?? { name, meaning, refs: [] };
    if (!idea.meaning && meaning) idea.meaning = meaning;
    const ref = label ? labelRef(label) : null;
    if (ref && !idea.refs.includes(ref)) idea.refs.push(ref);
    ideas.set(k, idea);
  };
  const links: Graph["links"] = [];
  for (const m of maps) {
    for (const i of m.ideas) add(i.name, i.page, i.meaning ?? "");
    for (const l of m.links) {
      if (l.verdict !== "supported") continue;
      add(l.from, null);
      add(l.to, null);
      links.push({ a: key(l.from), b: key(l.to), type: l.type, ref: labelRef(l.page) });
    }
  }
  return { ideas, links };
}

/** The ideas a question names, longest names first; a name inside one already found ("testing" in "unit testing") is skipped. */
export function matchIdeas(question: string, graph: Graph): string[] {
  const q = ` ${key(question).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ")} `;
  const taken: [number, number][] = [];
  const found: string[] = [];
  for (const k of [...graph.ideas.keys()].sort((a, b) => b.length - a.length)) {
    const at = q.indexOf(` ${k} `);
    if (at < 0) continue;
    const span: [number, number] = [at, at + k.length + 1];
    if (taken.some(([s, e]) => span[0] < e && span[1] > s)) continue;
    taken.push(span);
    found.push(k);
  }
  return found;
}

const MEANING_WANT = 3;
const cosine = (a: Float32Array, b: Float32Array) => {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i]! * b[i]!; x += a[i]! * a[i]!; y += b[i]! * b[i]!; }
  return d / Math.sqrt(x * y);
};

/** Fewer than 2 ideas found by name: add the ideas closest in meaning to the question, up to 3 in all. */
export function addByMeaning(found: string[], question: Float32Array, ideaVectors: Map<string, Float32Array>): { ideas: string[]; byMeaning: string[] } {
  if (found.length >= 2) return { ideas: found, byMeaning: [] };
  const ranked = [...ideaVectors.entries()].filter(([k]) => !found.includes(k)).map(([k, v]) => [k, cosine(question, v)] as const).sort((a, b) => b[1] - a[1]);
  const byMeaning = ranked.slice(0, MEANING_WANT - found.length).map(([k]) => k);
  return { ideas: [...found, ...byMeaning], byMeaning };
}

/** The saved idea vectors (step 1, "name: meaning", voyage-4) by idea key. */
export function readIdeaVectors(graph: Graph): Map<string, Float32Array> {
  const file = `${EVAL_DIR}/map-idea-vectors.json`;
  const saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, number[]>) : {};
  const out = new Map<string, Float32Array>();
  for (const [k, i] of graph.ideas) {
    const v = saved[createHash("sha1").update(`${i.name}: ${i.meaning}`).digest("hex")];
    if (v) out.set(k, Float32Array.from(v));
  }
  return out;
}

/** The shortest path between two ideas, as the links on it (links work both ways here). */
function path(graph: Graph, from: string, to: string): Graph["links"] | null {
  const prev = new Map<string, Graph["links"][number] | null>([[from, null]]);
  let frontier = [from];
  for (let hop = 0; hop < MAX_HOPS && frontier.length; hop++) {
    const next: string[] = [];
    for (const n of frontier) {
      for (const l of graph.links) {
        const other = l.a === n ? l.b : l.b === n ? l.a : null;
        if (!other || prev.has(other)) continue;
        prev.set(other, l);
        next.push(other);
      }
    }
    if (prev.has(to)) break;
    frontier = next;
  }
  if (!prev.has(to)) return null;
  const out: Graph["links"] = [];
  for (let n = to; n !== from; ) {
    const l = prev.get(n)!;
    out.unshift(l);
    n = l.a === n ? l.b : l.a;
  }
  return out;
}

/** The pages the graph sends: each idea's page, then the pages of the links joining them (or, if none join them, their own links). */
export function graphPages(graph: Graph, ideas: string[], limit = SEARCH_PAGES): string[] {
  const refs: string[] = [];
  const push = (r: string | null | undefined) => {
    if (r && !refs.includes(r)) refs.push(r);
  };
  for (const k of ideas) push(graph.ideas.get(k)?.refs[0]);
  let joined = false;
  for (let i = 0; i < ideas.length; i++) {
    for (let j = i + 1; j < ideas.length; j++) {
      const p = path(graph, ideas[i]!, ideas[j]!);
      if (!p) continue;
      joined = true;
      for (const l of p) {
        push(l.ref);
        for (const end of [l.a, l.b]) push(graph.ideas.get(end)?.refs[0]);
      }
    }
  }
  if (!joined) for (const k of ideas) for (const l of graph.links) if (l.a === k || l.b === k) push(l.ref);
  for (const k of ideas) for (const r of graph.ideas.get(k)?.refs.slice(1) ?? []) push(r);
  return refs.slice(0, limit);
}

/** Two lists taken in turn, without repeats. */
export function interleave(a: string[], b: string[], limit = SEARCH_PAGES): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < limit && (i < a.length || i < b.length); i++) {
    for (const r of [a[i], b[i]]) if (r && !out.includes(r) && out.length < limit) out.push(r);
  }
  return out;
}

// ---------- The run ----------

type Scores = Record<string, number>;
interface Row { id: string; kind: string; wording: string; ideas: string[]; byMeaning: string[]; refs: Record<string, string[]>; scores: Record<string, Scores> }

async function main() {
  const paid = process.argv.includes("--yes");
  const questions = readGraphQuestions();
  const maps = Object.entries(readMaps()).filter(([id]) => id.startsWith("C")).map(([, m]) => m as unknown as SavedMap);
  const graph = buildGraph(maps);
  console.log(`Graph: ${graph.ideas.size} ideas, ${graph.links.length} supported links, from ${maps.length} maps.`);

  // E on the CS book: its teaching pages (no practice pages), the vectors copied from the app (cs-vectors.ts).
  const book = readBookPages("cs");
  const teaching = book.pages.filter((p) => !p.practice).map((p) => ({ materialId: "cs", pdfPage: p.pdfPage, text: readPage("cs", p.pdfPage) }));
  const index = new PageIndex(teaching);
  const store = loadVectors("cs", "voyage-4", 1024);
  if (store.refs.length === 0) throw new Error("No CS page vectors: run evals/cs-vectors.ts first.");
  const vectors = store.refs.map((r, i) => ({ item: r, vector: store.vectors[i]! }));
  const text = new Map(teaching.map((p) => [`cs:${p.pdfPage}`, p.text]));
  const bench = openBench({ paid });
  const ideaVectors = readIdeaVectors(graph);
  console.log(`Idea vectors saved for ${ideaVectors.size} of ${graph.ideas.size} ideas.`);

  // Haiku's textbook terms, as the app asks for them before searching; saved once.
  const terms: Record<string, string[]> = existsSync(TERMS_FILE) ? JSON.parse(readFileSync(TERMS_FILE, "utf8")) : {};
  const missing = questions.filter((q) => !terms[q.id]);
  if (missing.length && !paid) {
    console.log(`${missing.length} questions have no saved Haiku terms. Run with --yes to buy them (about $0.004).`);
    return;
  }
  if (missing.length) {
    const provider = await createProvider({ ...process.env, PROVIDER: "claude" });
    for (const q of missing) {
      const r = await provider.searchTerms({ subject: "Introduction to Computer Science", question: q.q });
      terms[q.id] = r.terms;
      logSpend("graph test terms", r.inputTokens * PRICES.haikuIn + r.outputTokens * PRICES.haikuOut);
      writeFileSync(TERMS_FILE, JSON.stringify(terms, null, 1));
    }
  }

  const rows: Row[] = [];
  for (const q of questions) {
    const hits = index.search(q.q, terms[q.id]!.join(", "), 30, EXTRA_WEIGHT);
    let e: string[];
    try {
      const r = await smartRank({
        question: q.q,
        wordHits: hits.map((h) => ({ ref: `${h.page.materialId}:${h.page.pdfPage}`, score: h.score })),
        vectors,
        textOf: (ref) => text.get(ref) ?? "",
        tools: { embedder: bench.lab.embedder, reranker: bench.lab.reranker },
        limit: SEARCH_PAGES,
        timeoutMs: 60_000,
      });
      if (!r.reranked) throw new NotCached("A rerank");
      e = r.refs;
    } catch (err) {
      if (err instanceof NotCached) {
        console.log(`${q.id}: ${err.message} is not saved. Run with --yes to buy it.`);
        return;
      }
      throw err;
    }
    const [qv] = (await bench.lab.embedder.embed([q.q], "query")).vectors;
    const { ideas, byMeaning } = addByMeaning(matchIdeas(q.q, graph), qv!, ideaVectors);
    const g = graphPages(graph, ideas);
    const refs = { E: e, graph: g, "E+graph": interleave(g, e) };
    const scores: Record<string, Scores> = {};
    for (const [method, r] of Object.entries(refs)) {
      const grade = searchGrade(JSON.stringify({ refs: r, weak: false, method: "smart" }), { vars: { groups: JSON.stringify(q.groups) } });
      scores[method] = { first: grade.namedScores!.first!, sent: grade.namedScores!.sent!, "every part sent": grade.namedScores!["every part sent"] ?? grade.namedScores!.sent!, pages: r.length };
    }
    const wording = (q as Question & { wording?: string }).wording ?? "";
    rows.push({ id: q.id, kind: q.kind, wording, ideas: ideas.map((k) => graph.ideas.get(k)!.name), byMeaning: byMeaning.map((k) => graph.ideas.get(k)!.name), refs, scores });
    console.log(`${q.id} ideas: ${ideas.map((k) => graph.ideas.get(k)!.name + (byMeaning.includes(k) ? " (meaning)" : "")).join(", ") || "none"}`);
    for (const [m, r] of Object.entries(refs)) console.log(`   ${m.padEnd(8)} ${r.join(" ").padEnd(34)} every part ${scores[m]!["every part sent"]}`);
  }

  const summarise = (rs: Row[]) => {
    const total = (m: string, s: string) => rs.reduce((n, r) => n + r.scores[m]![s]!, 0);
    return Object.fromEntries(["E", "graph", "E+graph"].map((m) => [m, { first: total(m, "first"), sent: total(m, "sent"), "every part sent": total(m, "every part sent"), "pages sent": total(m, "pages") }]));
  };
  const summary = {
    all: summarise(rows),
    "map's names": summarise(rows.filter((r) => r.wording === "map's names")),
    "own words": summarise(rows.filter((r) => r.wording === "own words")),
  };
  for (const [name, s] of Object.entries(summary)) {
    console.log(`\n${name} (${name === "all" ? rows.length : rows.filter((r) => r.wording === name).length} questions):`);
    console.table(s);
  }
  const s = bench.spent();
  writeFileSync(RESULTS_FILE, JSON.stringify({ version: GRAPH_VERSION, at: new Date().toISOString(), questions: rows.length, summary, rows }, null, 1));
  console.log(`Saved ${RESULTS_FILE}. Voyage tokens bought this run: ${s.voyageTokens}.`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("evals/graphrag.ts")) await main();
