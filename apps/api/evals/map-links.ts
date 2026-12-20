import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { MY_ANSWER_VERSION } from "../src/check-my-answer.ts";
import { ClaudeProvider } from "../src/claude.ts";
import { EVAL_DIR, NotCached, PRICES, logSpend } from "../src/retrieval/bench.ts";
import { checkLinks, linkPages, linkSentence, type LinkToCheck, type LinkType, type MapLink } from "../src/subject-map.ts";
import { benchTopics, readMaps } from "./subject-map-bench.ts";

/**
 * R5 step 2: does the check catch wrong links? Every link the pipeline kept is checked as a student's link would be
 * (its two ideas' pages and the topic's best-matching pages), alongside planted wrong versions of it:
 *   reversed     the two ideas swapped ("Testing is a type of unit testing"); not for "contrasts with", which works both ways
 *   wrong type   increases ↔ decreases; "contrasts with" ↔ "is a type of"; anything else → "contrasts with"
 *   unrelated    two ideas of the same topic that the book links nowhere, joined by "causes"
 * Each kind is checked in its own calls, so a link and its wrong versions are never side by side.
 *   npx tsx --env-file-if-exists=../../.env evals/map-links.ts [--yes] [--only=cs]
 */

export type PlantKind = "correct" | "reversed" | "wrong type" | "unrelated";
interface Case extends LinkToCheck {
  topic: string;
  kind: PlantKind;
  of: string;
}

const RESULTS_FILE = `${EVAL_DIR}/map-link-checks-${MY_ANSWER_VERSION}.json`;

const WRONG_TYPE: Partial<Record<LinkType, LinkType>> = { increases: "decreases", decreases: "increases", "contrasts with": "is a type of", "is a type of": "contrasts with" };

export function plant(topic: string, links: MapLink[], ideas: string[]): Omit<Case, "n">[] {
  const out: Omit<Case, "n">[] = [];
  const linked = new Set(links.flatMap((l) => [`${l.from}|${l.to}`, `${l.to}|${l.from}`]));
  for (const l of links) {
    const of = linkSentence(l);
    out.push({ topic, kind: "correct", of, from: l.from, type: l.type, to: l.to });
    if (l.type !== "contrasts with") out.push({ topic, kind: "reversed", of, from: l.to, type: l.type, to: l.from });
    out.push({ topic, kind: "wrong type", of, from: l.from, type: WRONG_TYPE[l.type] ?? "contrasts with", to: l.to });
  }
  // Unrelated: one per kept link, pairing ideas in turn, skipping pairs the book links.
  const pairs: [string, string][] = [];
  for (const a of ideas) for (const b of ideas) if (a !== b && !linked.has(`${a}|${b}`)) pairs.push([a, b]);
  for (let k = 0; k < links.length && pairs.length; k++) {
    const [a, b] = pairs[(k * 7) % pairs.length]!;
    out.push({ topic, kind: "unrelated", of: "", from: a, type: "causes", to: b });
  }
  return out;
}

export async function runLinkChecks(paid: boolean, only?: string) {
  const maps = readMaps();
  const saved: Record<string, { verdict: string; reason: string; bookWords: string }> = existsSync(RESULTS_FILE) ? JSON.parse(readFileSync(RESULTS_FILE, "utf8")) : {};
  const topics = benchTopics().filter((t) => maps[t.id] && (!only || t.subject === only));
  const cases: (Case & { key: string; pages: string[] })[] = [];
  const pagesFor = new Map<string, ReturnType<typeof linkPages>>();
  for (const t of topics) {
    const m = maps[t.id]!;
    const kept = m.links.filter((l) => !l.dropped);
    for (const c of plant(t.id, kept, m.ideas.map((i) => i.name))) {
      const n = cases.length + 1;
      const pages = linkPages(c, m.ideas, t.pages);
      const key = createHash("sha1").update(linkSentence(c)).update(pages.map((p) => p.label).join("|")).digest("hex");
      pagesFor.set(key, pages);
      cases.push({ ...c, n, key, pages: pages.map((p) => p.label) });
    }
  }
  const todo = cases.filter((c) => !saved[c.key]);
  if (todo.length && !paid) throw new NotCached(`${todo.length} link checks (about $${(todo.length * 0.0004).toFixed(2)})`);
  if (todo.length) {
    const claude = new ClaudeProvider({ model: "claude-sonnet-5-5", effort: "low" });
    for (const kind of ["correct", "reversed", "wrong type", "unrelated"] as const) {
      const batch = todo.filter((c) => c.kind === kind);
      if (!batch.length) continue;
      const r = await checkLinks((i) => claude.checkClaims(i), batch, (l) => pagesFor.get((l as (typeof cases)[number]).key)!);
      logSpend("map link checks (Haiku)", r.inputTokens * PRICES.haikuIn + r.outputTokens * PRICES.haikuOut);
      for (const l of r.links) saved[(l as unknown as (typeof cases)[number]).key] = { verdict: l.verdict, reason: l.reason, bookWords: l.bookWords };
      writeFileSync(RESULTS_FILE, JSON.stringify(saved, null, 1));
    }
  }
  return cases.map((c) => ({ ...c, ...saved[c.key]! }));
}

export function summarise(rows: Awaited<ReturnType<typeof runLinkChecks>>): void {
  const of = (k: PlantKind) => rows.filter((r) => r.kind === k);
  const correct = of("correct");
  console.log(`Correct links: ${correct.filter((r) => r.verdict === "supported").length} of ${correct.length} green, ${correct.filter((r) => r.verdict === "contradicts").length} red (false alarms), ${correct.filter((r) => r.verdict === "not in book").length} grey`);
  for (const k of ["reversed", "wrong type", "unrelated"] as const) {
    const r = of(k);
    console.log(`${k}: caught ${r.filter((x) => x.verdict !== "supported").length} of ${r.length} (red ${r.filter((x) => x.verdict === "contradicts").length}, grey ${r.filter((x) => x.verdict === "not in book").length})`);
  }
  const planted = rows.filter((r) => r.kind !== "correct");
  console.log(`All planted: caught ${planted.filter((r) => r.verdict !== "supported").length} of ${planted.length}`);
  const missed = planted.filter((r) => r.verdict === "supported");
  if (missed.length) console.log("\nMissed (marked green):\n" + missed.map((r) => `  ${r.topic} ${r.kind}: ${linkSentence(r)}  — ${r.reason}`).join("\n"));
  const alarms = correct.filter((r) => r.verdict !== "supported");
  if (alarms.length) console.log("\nCorrect links not green:\n" + alarms.map((r) => `  ${r.topic} ${r.verdict}: ${linkSentence(r)}  — ${r.reason}`).join("\n"));
}

if (import.meta.url === `file:///${process.argv[1]!.replace(/\\/g, "/")}`) {
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  try {
    summarise(await runLinkChecks(process.argv.includes("--yes"), only));
  } catch (err) {
    if (err instanceof NotCached) console.log(err.message);
    else throw err;
  }
}
