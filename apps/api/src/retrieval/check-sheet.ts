import { readFileSync, writeFileSync } from "node:fs";
import { snippet } from "../search.ts";
import { RETRIEVAL_DIR, bookDir, parseRef, readPage, readSet, type PageInfo } from "./common.ts";

/**
 * Validates the test set (every right page exists, isn't a practice page, and is in the question's book), then writes
 * a check sheet of 15 randomly picked questions for the founder to mark. The pick is seeded so it can be repeated.
 * The excerpts use the app's snippet function, for display only. Free, no AI.
 *   npx tsx src/retrieval/check-sheet.ts [seed]
 */
const seedArg = process.argv[2] ?? "20261218";
const set = readSet();
const sections = new Map<string, Map<number, PageInfo>>();
for (const b of Object.keys(set.books)) {
  const { pages } = JSON.parse(readFileSync(`${bookDir(b)}/sections.json`, "utf8")) as { pages: PageInfo[] };
  sections.set(b, new Map(pages.map((p) => [p.pdfPage, p])));
}
const pageInfo = (book: string, n: number): PageInfo | undefined => sections.get(book)?.get(n);

const problems: string[] = [];
const ids = new Set<string>();
const kinds: Record<string, number> = {};
for (const q of set.questions) {
  if (ids.has(q.id)) problems.push(`${q.id}: duplicate id`);
  ids.add(q.id);
  kinds[q.kind] = (kinds[q.kind] ?? 0) + 1;
  if (q.kind !== "Not in the book" && !q.groups.length) problems.push(`${q.id}: no right pages`);
  for (const ref of q.groups.flat()) {
    const { book, pdfPage } = parseRef(ref);
    const p = pageInfo(book, pdfPage);
    if (!p) problems.push(`${q.id}: ${ref} is not a page`);
    else if (p.practice) problems.push(`${q.id}: ${ref} is a practice page`);
    if (q.book !== "both" && book !== q.book) problems.push(`${q.id}: ${ref} is not in ${q.book}`);
  }
}
console.log(`${set.questions.length} questions`, kinds);
console.log(problems.length ? problems.join("\n") : "no problems found");
if (problems.length) process.exitCode = 1;

// A seeded shuffle, so the same pick can be made again.
let seed = Number(seedArg);
const rand = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pool = [...set.questions];
for (let i = pool.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [pool[i], pool[j]] = [pool[j]!, pool[i]!];
}
const pick = pool.slice(0, 15).sort((a, b) => a.id.localeCompare(b.id));

const out = [
  `# Retrieval test set ${set.version}: check sheet`,
  "",
  `*${new Date().toISOString().slice(0, 10)}. 15 of the ${set.questions.length} questions, picked at random (seed ${seedArg}). For each one, check that the pages listed really teach the answer, and that no better page was missed. Open the PDF at the printed page number, or read the excerpt.*`,
  "",
  "**How to mark:** write ✅ if the pages are right, or ❌ with a note. If more than 1 of the 15 is wrong, Claude Code rechecks all the questions.",
  "",
];
for (const q of pick) {
  out.push(`## ${q.id} · ${q.kind}`, "", `**Question:** ${q.q}${q.meaning ? `  \n*Meaning: ${q.meaning}*` : ""}`, "");
  if (!q.groups.length) {
    out.push("**Right answer:** nothing relevant in either book.", q.note ? `*${q.note}*` : "", "", "**Your mark:** ", "");
    continue;
  }
  q.groups.forEach((g, gi) => {
    if (q.groups.length > 1) out.push(`**Place ${gi + 1}** (any page counts):`, "");
    for (const ref of g) {
      const { book, pdfPage } = parseRef(ref);
      const p = pageInfo(book, pdfPage);
      const shown = snippet(readPage(book, pdfPage), q.q, q.meaning ?? "", 320)
        .map((x) => (x.hit ? `**${x.text}**` : x.text))
        .join("");
      out.push(`- **${set.books[book]?.title}, page ${p?.printed}** (PDF ${pdfPage}) · ${p?.section ?? "front matter"}  \n  > ${shown}`);
    }
    out.push("");
  });
  if (q.note) out.push(`*${q.note}*`, "");
  out.push("**Your mark:** ", "");
}
writeFileSync(`${RETRIEVAL_DIR}/v1-check-sheet.md`, out.join("\n"));
console.log(`sheet written: ${pick.map((q) => q.id).join(", ")}`);
