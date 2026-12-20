import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pageLabel } from "../src/book.ts";
import type { FoundPage } from "../src/check-my-answer.ts";
import { ClaudeProvider } from "../src/claude.ts";
import { RETRIEVAL_DIR, readPage } from "../src/retrieval/common.ts";
import { EVAL_DIR, NotCached, PRICES, logSpend } from "../src/retrieval/bench.ts";
import { VoyageEmbedder } from "../src/retrieval/vectors.ts";
import { MAP_VERSION, buildTopicMap, linkSentence, type MapIdea, type TopicMap } from "../src/subject-map.ts";
import { readLessons } from "./judge.ts";
import { TOPIC_IDS } from "./my-answer.ts";

/**
 * R5 step 1: the topic maps on the bench. Four computer science topics (chapter 9, pages set by hand from the
 * book's headings; you can mark these) and the six anatomy topics from R2 (for the planted-link test).
 * Topics of one subject run in order, so later ones merge into ideas the earlier ones found.
 *   npx tsx --env-file-if-exists=../../.env evals/subject-map-bench.ts          (free: saved maps, or the estimate)
 *   npx tsx --env-file-if-exists=../../.env evals/subject-map-bench.ts --yes    (buys the maps not saved yet)
 *   add --only=cs or --only=anatomy for one subject's topics
 */

export interface BenchTopic {
  id: string;
  subject: "cs" | "anatomy";
  title: string;
  pages: FoundPage[];
}

const CS_TITLE = "Introduction to Computer Science";
/** Printed page = PDF page − 10 (extract-book.ts: 915 pages agree). */
const csPages = (from: number, to: number): FoundPage[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i).map((p) => ({ label: pageLabel(CS_TITLE, p, p - 10), materialId: "cs", pdfPage: p, text: readPage("cs", p).trim() }));

export function benchTopics(): BenchTopic[] {
  const lessons = readLessons();
  return [
    { id: "C01", subject: "cs", title: "Traditional and agile process models", pages: csPages(450, 453) },
    { id: "C02", subject: "cs", title: "Software process framework activities", pages: csPages(453, 465) },
    { id: "C03", subject: "cs", title: "Software testing", pages: csPages(478, 485) },
    { id: "C04", subject: "cs", title: "Software reuse", pages: csPages(491, 495) },
    ...TOPIC_IDS.map((id) => {
      const l = lessons.find((x) => x.id === id)!;
      return {
        id,
        subject: "anatomy" as const,
        title: l.title,
        pages: l.pages.map((p) => ({ label: p.label, materialId: p.materialId, pdfPage: p.pdfPage, text: readPage("anatomy", p.pdfPage).trim() })),
      };
    }),
  ];
}

export const MAPS_FILE = `${EVAL_DIR}/maps-${MAP_VERSION}.json`;
export const readMaps = (): Record<string, TopicMap & { topic: string; subject: string; ms: number }> =>
  existsSync(MAPS_FILE) ? JSON.parse(readFileSync(MAPS_FILE, "utf8")) : {};

/** Rough cost of one topic, from its pages: Sonnet reads them once, Haiku checks ~15 links on them. */
export function estimate(t: BenchTopic): number {
  const tokens = t.pages.reduce((n, p) => n + p.text.length, 0) / 4;
  return tokens * (2 / 1e6) + 3000 * (10 / 1e6) + 5 * (12_000 * PRICES.haikuIn + 600 * PRICES.haikuOut);
}

const VECTORS_FILE = `${RETRIEVAL_DIR}/evals/map-idea-vectors.json`;

export async function runMaps(paid: boolean, only?: string, recheck: string[] = []): Promise<void> {
  const maps = readMaps();
  // Rechecking: Sonnet's saved ideas and links go through the pipeline again (label matching, check, merge);
  // only the Haiku checks are bought again. For topics without merges, the saved map holds everything Sonnet wrote.
  const reuse = new Map<string, TopicMap>();
  for (const id of recheck) {
    const m = maps[id];
    if (!m || m.merged.length) throw new Error(`${id}: nothing saved, or it had merges, so Sonnet's output isn't all there`);
    reuse.set(id, m);
    delete maps[id];
  }
  const chosen = benchTopics().filter((t) => !only || t.subject === only);
  const todo = chosen.filter((t) => !maps[t.id]);
  if (!todo.length) return;
  if (!paid) throw new NotCached(`${todo.length} topic maps (about $${todo.reduce((s, t) => s + estimate(t), 0).toFixed(2)})`);
  const claude = new ClaudeProvider({ model: "claude-sonnet-5-5", effort: "low" });
  const voyage = new VoyageEmbedder();
  const saved: Record<string, number[]> = existsSync(VECTORS_FILE) ? JSON.parse(readFileSync(VECTORS_FILE, "utf8")) : {};
  const embed = async (texts: string[]) => {
    const missing = texts.filter((t) => !saved[sha(t)]);
    if (missing.length) {
      const r = await voyage.embed(missing, "document");
      logSpend("idea vectors", r.tokens * PRICES.embed);
      missing.forEach((t, i) => (saved[sha(t)] = Array.from(r.vectors[i]!)));
      writeFileSync(VECTORS_FILE, JSON.stringify(saved));
    }
    return texts.map((t) => Float32Array.from(saved[sha(t)]!));
  };
  for (const t of chosen) {
    if (maps[t.id]) continue;
    const order = benchTopics().map((x) => x.id);
    const existing: MapIdea[] = Object.entries(maps)
      .filter(([id, m]) => m.subject === t.subject && order.indexOf(id) < order.indexOf(t.id))
      .flatMap(([, m]) => m.ideas);
    const old = reuse.get(t.id);
    const started = performance.now();
    const map = await buildTopicMap(
      {
        extract: old
          ? async () => ({
              ideas: old.ideas.map((i) => ({ name: i.name, meaning: i.meaning, page: i.page })),
              links: old.links.map((l) => ({ from: l.from, type: l.type, to: l.to, book_words: l.bookWords, page: l.page })),
              inputTokens: 0,
              outputTokens: 0,
            })
          : (i) => claude.topicMap(i),
        checkClaims: (i) => claude.checkClaims(i),
        existing,
        embed,
      },
      { topic: t.title, pages: t.pages },
    );
    const u = map.usage;
    logSpend("topic map (Sonnet)", u.inputTokens * (2 / 1e6) + u.outputTokens * (10 / 1e6));
    logSpend("topic map link checks (Haiku)", u.checkInputTokens * PRICES.haikuIn + u.checkOutputTokens * PRICES.haikuOut);
    maps[t.id] = { ...map, topic: t.title, subject: t.subject, ms: performance.now() - started };
    writeFileSync(MAPS_FILE, JSON.stringify(maps, null, 1));
    const kept = map.links.filter((l) => !l.dropped).length;
    console.log(`${t.id} ${t.title}: ${map.ideas.length} ideas, ${kept} of ${map.links.length} links kept, ${map.merged.length} merged, ${Math.round(maps[t.id]!.ms / 1000)} s`);
  }
}

const sha = (s: string) => createHash("sha1").update(s).digest("hex");

/** Prints each saved map, briefly. */
export function showMaps(): void {
  for (const [id, m] of Object.entries(readMaps())) {
    console.log(`\n${id} ${m.topic} (${m.subject}): ${m.ideas.length} ideas`);
    for (const l of m.links) console.log(`  ${l.dropped ? "x" : "+"} ${linkSentence(l)}${l.dropped ? `   [${l.dropped}]` : ""}`);
    if (m.merged.length) console.log(`  merged: ${m.merged.map((x) => `${x.name} → ${x.into}`).join(", ")}`);
  }
}

if (import.meta.url === `file:///${process.argv[1]!.replace(/\\/g, "/")}`) {
  const paid = process.argv.includes("--yes");
  try {
    const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
    const recheck = process.argv.find((a) => a.startsWith("--recheck="))?.slice(10).split(",") ?? [];
    await runMaps(paid, only, recheck);
    showMaps();
  } catch (err) {
    if (err instanceof NotCached) console.log(err.message);
    else throw err;
  }
}
