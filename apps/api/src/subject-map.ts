import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { CLAIMS_PER_CALL, ClaimCheckSchema, PAGES_PER_CLAIM, checkContent, groupForCheck, realQuote, type FoundPage } from "./check-my-answer.ts";
import { traced } from "./tracing.ts";

/**
 * R5 (19 Dec 2026): the subject map. Proposal: C:\dev\proposals\2026-12-19-study-tree-r5-subject-map.md.
 * Once per topic: Sonnet pulls the topic's main ideas and the links its pages state; each link's book words must
 * really be on its page, and each link is checked against the pages like a claim in Check my answer (so a link
 * written the wrong way round is dropped); ideas that are the same as ones the subject already has (another
 * name, close meaning) are merged. A student's own link is checked the same way, as the sentence it makes.
 */

export const MAP_VERSION = "v1";

type ClaimCheck = z.infer<typeof ClaimCheckSchema>["checks"][number];

/** One fixed list for now, plain words; other subjects get their own later. */
export const LINK_TYPES = ["causes", "leads to", "increases", "decreases", "is part of", "is a type of", "contrasts with", "is an example of", "needs"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const MapSchema = z.object({
  ideas: z.array(
    z.object({
      name: z.string().describe("The idea's name as the book uses it, 1 to 5 words."),
      meaning: z.string().describe("One plain sentence: what it is."),
      page: z.string().describe("The label of the page that explains it, exactly as written."),
    }),
  ),
  links: z.array(
    z.object({
      from: z.string().describe("An idea's name, exactly as in ideas."),
      type: z.enum(LINK_TYPES),
      to: z.string().describe("Another idea's name, exactly as in ideas."),
      book_words: z.string().describe("The page's own sentence that states this link, copied exactly."),
      page: z.string().describe("The label of that page, exactly as written."),
    }),
  ),
});
export type TopicMapOut = z.infer<typeof MapSchema>;

export const MAP_SYSTEM = [
  "You help a student build a concept map of one topic from their own textbook. You get the topic's name and its pages, each starting with its label in square brackets.",
  "First pick the topic's 8 to 12 main ideas: the ones a student must know and connect. Name each as the book names it, in 1 to 5 words; give its meaning in one plain sentence and the page that explains it.",
  `Then list the links the pages state between those ideas, 8 to 20 of them. Each link reads as a sentence "from, type, to" that is true by the pages, e.g. "Unit testing" "is a type of" "Software testing". The type is one of: ${LINK_TYPES.join(", ")}.`,
  "Direction matters: if the page says A leads to B, write from A to B, never the other way round.",
  "Only links the pages state, not your own knowledge. book_words: the page's own sentence that states the link, copied exactly; page: its label.",
  "Use only idea names from your ideas list, spelled exactly the same.",
].join(" ");

/** The link as a sentence, for the check and for the card's answer. */
export function linkSentence(l: { from: string; type: LinkType; to: string }): string {
  return `${l.from} ${l.type} ${lowerFirst(l.to)}.`;
}

/** The card's question side. */
export function cardQuestion(l: { from: string; type: LinkType; to: string }): string {
  const a = l.from;
  const b = lowerFirst(l.to);
  switch (l.type) {
    case "causes":
    case "leads to":
    case "increases":
    case "decreases":
      return `How does ${lowerFirst(a)} affect ${b}?`;
    case "is part of":
      return `What is ${lowerFirst(a)} a part of?`;
    case "is a type of":
      return `What kind of thing is ${lowerFirst(a)}?`;
    case "contrasts with":
      return `How does ${lowerFirst(a)} differ from ${b}?`;
    case "is an example of":
      return `What is ${lowerFirst(a)} an example of?`;
    case "needs":
      return `What does ${lowerFirst(a)} need?`;
  }
}

/** Lower-cases a first letter unless the word looks like a name or short form ("DNA", "Agile"). */
function lowerFirst(s: string): string {
  const first = s.split(" ")[0] ?? "";
  if (first.length > 1 && first === first.toUpperCase()) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}

export interface MapIdea {
  name: string;
  meaning: string;
  page: string;
  /** Other names merged into this one ("SA node" for "Sinoatrial node"). */
  aka: string[];
}
export interface MapLink {
  from: string;
  type: LinkType;
  to: string;
  bookWords: string;
  page: string;
  verdict: ClaimCheck["verdict"] | "not checked";
  reason: string;
  /** Why it was dropped, if it was. */
  dropped?: string;
}
export interface TopicMap {
  ideas: MapIdea[];
  links: MapLink[];
  /** New ideas found to be ones the subject already has: their name, and the old idea they joined. */
  merged: { name: string; into: string }[];
  usage: { inputTokens: number; outputTokens: number; checkInputTokens: number; checkOutputTokens: number };
}

export interface MapDeps {
  /** Sonnet: ideas and links from the pages. */
  extract(input: { content: string }): Promise<TopicMapOut & { inputTokens: number; outputTokens: number }>;
  /** Haiku: R2's claim check. */
  checkClaims(input: { content: string }): Promise<{ checks: ClaimCheck[]; inputTokens: number; outputTokens: number }>;
  /** Ideas the subject already has, to merge new ones into (from other topics). */
  existing?: MapIdea[];
  /** Embeds names with meanings; used only when there are existing ideas. */
  embed?(texts: string[]): Promise<Float32Array[]>;
}

/** At or above this (names with meanings), two ideas are the same; below it they stay apart. Measured in the R5 eval. */
export const SAME_SURE = 0.9;

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb || 1);
}

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** A page label as the model wrote it, sometimes with the square brackets the pages are shown in. */
export const cleanLabel = (s: string) => s.trim().replace(/^\[/, "").replace(/\]$/, "").trim();

const State = Annotation.Root({
  topic: Annotation<string>(),
  pages: Annotation<FoundPage[]>(),
  ideas: Annotation<MapIdea[]>({ reducer: (_a, b) => b, default: () => [] }),
  links: Annotation<MapLink[]>({ reducer: (_a, b) => b, default: () => [] }),
  merged: Annotation<TopicMap["merged"]>({ reducer: (_a, b) => b, default: () => [] }),
  usage: Annotation<TopicMap["usage"]>({
    reducer: (a, b) => ({
      inputTokens: a.inputTokens + b.inputTokens,
      outputTokens: a.outputTokens + b.outputTokens,
      checkInputTokens: a.checkInputTokens + b.checkInputTokens,
      checkOutputTokens: a.checkOutputTokens + b.checkOutputTokens,
    }),
    default: () => ({ inputTokens: 0, outputTokens: 0, checkInputTokens: 0, checkOutputTokens: 0 }),
  }),
});

function mapGraph(deps: MapDeps) {
  return new StateGraph(State)
    // 1. Sonnet: the ideas and the links the pages state.
    .addNode("pull", async (s) => {
      const content = `Topic: ${s.topic}\n\nPages:\n\n${s.pages.map((p) => `[${p.label}]\n${p.text}`).join("\n\n---\n\n")}`;
      const out = await deps.extract({ content });
      const ideas: MapIdea[] = [];
      for (const i of out.ideas) if (!ideas.some((x) => flat(x.name) === flat(i.name))) ideas.push({ ...i, page: cleanLabel(i.page), aka: [] });
      const known = new Set(ideas.map((i) => flat(i.name)));
      const byLabel = new Map(s.pages.map((p) => [p.label, p]));
      const links: MapLink[] = out.links.map((l) => {
        const base = { from: l.from, type: l.type, to: l.to, bookWords: l.book_words, page: cleanLabel(l.page), verdict: "not checked" as const, reason: "" };
        if (!known.has(flat(l.from)) || !known.has(flat(l.to))) return { ...base, dropped: "names an idea that isn't in the list" };
        if (flat(l.from) === flat(l.to)) return { ...base, dropped: "links an idea to itself" };
        const page = byLabel.get(base.page);
        if (!page || !realQuote(page.text, l.book_words)) return { ...base, dropped: "its book words aren't on its page" };
        return base;
      });
      return { ideas, links, usage: { inputTokens: out.inputTokens, outputTokens: out.outputTokens, checkInputTokens: 0, checkOutputTokens: 0 } };
    })
    // 2. Haiku: each kept link checked as a claim against its page, in groups, all at once.
    .addNode("check", async (s) => {
      const byLabel = new Map(s.pages.map((p) => [p.label, p]));
      const open = s.links.map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => !l.dropped);
      const claims = new Map(open.map(({ l, n }) => [n, { claim: linkSentence(l), quote: "", pages: [byLabel.get(l.page)!] }]));
      const groups = groupForCheck(open.map(({ n }) => ({ n, pages: claims.get(n)!.pages })), CLAIMS_PER_CALL);
      const results = await Promise.all(groups.map((g) => deps.checkClaims({ content: checkContent(g, claims) })));
      const verdicts = new Map(results.flatMap((r) => r.checks).map((c) => [c.n, c]));
      const links = s.links.map((l, i) => {
        if (l.dropped) return l;
        const v = verdicts.get(i + 1);
        if (!v) return { ...l, dropped: "the check gave no verdict" };
        const checked = { ...l, verdict: v.verdict, reason: v.reason };
        return v.verdict === "supported" ? checked : { ...checked, dropped: `the check says ${v.verdict}` };
      });
      const usage = results.reduce((u, r) => ({ ...u, checkInputTokens: u.checkInputTokens + r.inputTokens, checkOutputTokens: u.checkOutputTokens + r.outputTokens }), { inputTokens: 0, outputTokens: 0, checkInputTokens: 0, checkOutputTokens: 0 });
      return { links, usage };
    })
    // 3. Ideas the subject already has under another name: merged into the old one, and the links follow.
    .addNode("merge", async (s) => {
      const old = deps.existing ?? [];
      if (!old.length || !deps.embed) return {};
      const text = (i: MapIdea) => `${i.name}: ${i.meaning}`;
      const vectors = await deps.embed([...old.map(text), ...s.ideas.map(text)]);
      const oldV = vectors.slice(0, old.length);
      const rename = new Map<string, string>();
      for (const [k, idea] of s.ideas.entries()) {
        const v = vectors[old.length + k]!;
        let best = -1, at = -1;
        for (const [j, ov] of oldV.entries()) {
          const c = flat(old[j]!.name) === flat(idea.name) ? 1 : cosine(v, ov);
          if (c > best) [best, at] = [c, j];
        }
        if (best >= SAME_SURE) rename.set(idea.name, old[at]!.name);
      }
      const ideas = s.ideas.filter((i) => !rename.has(i.name));
      const links = s.links.map((l) => ({ ...l, from: rename.get(l.from) ?? l.from, to: rename.get(l.to) ?? l.to }));
      return { ideas, links, merged: [...rename].map(([name, into]) => ({ name, into })) };
    })
    .addEdge(START, "pull")
    .addEdge("pull", "check")
    .addEdge("check", "merge")
    .addEdge("merge", END)
    .compile();
}

/** Ideas and checked links for one topic. */
export const buildTopicMap = traced(
  "topic map",
  async (deps: MapDeps, input: { topic: string; pages: FoundPage[] }): Promise<TopicMap> => {
    const out = await mapGraph(deps).invoke({ topic: input.topic, pages: input.pages });
    return { ideas: out.ideas, links: out.links, merged: out.merged, usage: out.usage };
  },
  { inputs: (_deps, input) => ({ topic: input.topic, pages: input.pages.length }) },
);

// ---------- A student's link ----------

export interface LinkToCheck {
  n: number;
  from: string;
  type: LinkType;
  to: string;
}
export interface CheckedLink extends LinkToCheck {
  verdict: ClaimCheck["verdict"];
  reason: string;
  page: string;
  bookWords: string;
}

/**
 * The pages to check a link against: the pages that explain its two ideas, then the topic's pages that share the
 * most words with the sentence, up to PAGES_PER_CLAIM.
 */
export function linkPages(link: { from: string; type: LinkType; to: string }, ideas: MapIdea[], pages: FoundPage[]): FoundPage[] {
  const out: FoundPage[] = [];
  const add = (p: FoundPage | undefined) => {
    if (p && !out.includes(p) && out.length < PAGES_PER_CLAIM) out.push(p);
  };
  for (const name of [link.from, link.to]) {
    const idea = ideas.find((i) => flat(i.name) === flat(name) || i.aka.some((a) => flat(a) === flat(name)));
    add(pages.find((p) => p.label === idea?.page));
  }
  const words = [...new Set(flat(`${link.from} ${link.to}`).split(" ").filter((w) => w.length >= 4))];
  const score = (p: FoundPage) => words.filter((w) => p.text.toLowerCase().includes(w)).length;
  for (const p of [...pages].sort((a, b) => score(b) - score(a))) if (score(p) > 0) add(p);
  return out;
}

/** Checks links as sentences, CLAIMS_PER_CALL to a call, all at once (R2's check). A link with no verdict counts as not in the book. */
export async function checkLinks(
  checkClaims: MapDeps["checkClaims"],
  links: LinkToCheck[],
  pagesOf: (l: LinkToCheck) => FoundPage[],
): Promise<{ links: CheckedLink[]; inputTokens: number; outputTokens: number }> {
  const claims = new Map(links.map((l) => [l.n, { claim: linkSentence(l), quote: "", pages: pagesOf(l) }]));
  const groups = groupForCheck(links.map((l) => ({ n: l.n, pages: claims.get(l.n)!.pages })), CLAIMS_PER_CALL);
  const results = await Promise.all(groups.map((g) => checkClaims({ content: checkContent(g, claims) })));
  const byN = new Map(results.flatMap((r) => r.checks).map((c) => [c.n, c]));
  return {
    links: links.map((l) => {
      const c = byN.get(l.n);
      return { ...l, verdict: c?.verdict ?? "not in book", reason: c?.reason ?? "no pages to check it against", page: cleanLabel(c?.page ?? ""), bookWords: c?.book_words ?? "" };
    }),
    inputTokens: results.reduce((s, r) => s + r.inputTokens, 0),
    outputTokens: results.reduce((s, r) => s + r.outputTokens, 0),
  };
}
