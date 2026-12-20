import { normalise, type Embedder } from "./retrieval/vectors.ts";

/**
 * R6 step 8 (20 Dec 2026): tool loadout (course Week 2 Session 2). An agent connected to study tree, Google Calendar
 * and Google Drive has about 30 tools; their definitions are long (Drive's search_files alone is ~900 words) and are
 * sent with every model call. A loadout gives the model only the few tools closest to the request.
 * Two ways to find the closest: words shared with the tool's name and description, or meaning (embeddings).
 * Measured in evals/loadout-eval.ts.
 */

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What is compared with the request: the name with its words split, and the description (optionally only its start). */
export function toolText(t: ToolDef, maxChars = Infinity): string {
  const desc = t.description.length > maxChars ? t.description.slice(0, maxChars) : t.description;
  return `${t.name.replace(/_/g, " ")}: ${desc}`;
}

const STOP = new Set("a an and are as at be by can do does for from i in is it its me my of on or so that the this to was what when which with you your".split(" "));
const words = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|es|s|ed)$/, "") : w));

/** Words: BM25 over the tools' texts (k1 1.2, b 0.75). Free. */
export function byWords(tools: ToolDef[], maxChars = Infinity): (request: string, k: number) => string[] {
  const docs = tools.map((t) => words(toolText(t, maxChars)));
  const avg = docs.reduce((s, d) => s + d.length, 0) / docs.length;
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log(1 + (docs.length - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
  return (request, k) => {
    const q = [...new Set(words(request))];
    const scored = docs.map((d, i) => {
      let s = 0;
      for (const w of q) {
        const tf = d.filter((x) => x === w).length;
        if (tf) s += idf(w) * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.length) / avg)));
      }
      return { name: tools[i]!.name, s };
    });
    return scored.sort((a, b) => b.s - a.s).slice(0, k).map((x) => x.name);
  };
}

/** Meaning: the tools' texts are embedded once; each request once. */
export async function byMeaning(tools: ToolDef[], embedder: Embedder, maxChars = Infinity): Promise<{ choose: (request: string, k: number) => Promise<string[]>; tokens: number }> {
  const { vectors, tokens } = await embedder.embed(tools.map((t) => toolText(t, maxChars)), "document");
  const items = vectors.map((v, i) => ({ name: tools[i]!.name, v: normalise(v) }));
  let used = tokens;
  const meter = {
    tokens: 0,
    choose: async (request: string, k: number) => {
      const r = await embedder.embed([request], "query");
      used += r.tokens;
      meter.tokens = used;
      const q = normalise(r.vectors[0]!);
      return items
        .map((x) => ({ name: x.name, s: x.v.reduce((s, a, i) => s + a * q[i]!, 0) }))
        .sort((a, b) => b.s - a.s)
        .slice(0, k)
        .map((x) => x.name);
    },
  };
  meter.tokens = used;
  return meter;
}

/** A request is served when each of its needs (any one of the tools listed in it) is among the chosen. */
export function served(chosen: string[], needs: string[][]): boolean {
  return needs.every((alts) => alts.some((n) => chosen.includes(n)));
}
