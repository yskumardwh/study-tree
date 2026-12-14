import type { Usage } from "@study-tree/contracts";

/**
 * Main page B (11 Dec): what a chat cost, roughly. Prices are US dollars per million tokens (input, output),
 * from Anthropic's price list on 11 Dec 2026. Cache and batch prices are left out: this is a rough guide.
 * Haiku 5.5 is the price for prompts of 100K tokens or fewer.
 */
const PRICES: [prefix: string, input: number, output: number][] = [
  ["claude-fable-5-2", 8, 40],
  ["claude-fable-5-1", 10, 50],
  ["claude-opus-5-5", 4, 20],
  ["claude-opus-5", 5, 25],
  ["claude-sonnet-5-5", 2, 10],
  ["claude-sonnet-5", 2, 10],
  ["claude-haiku-5-5", 0.1, 0.5],
];

export function priceOf(model: string | null): { input: number; output: number } | null {
  if (!model) return null;
  const hit = PRICES.find(([p]) => model === p || model.startsWith(`${p}-`));
  return hit ? { input: hit[1], output: hit[2] } : null;
}

/** 850 → "850", 2140 → "2.1k", 18400 → "18k", 1250000 → "1.3M". */
export function tokensText(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** Dollars, or null when a model's price is not known (fake answers, an older model). */
export function dollarsOf(usage: Usage[]): number | null {
  let sum = 0;
  for (const u of usage) {
    if (u.inputTokens === 0 && u.outputTokens === 0) continue;
    const p = priceOf(u.model);
    if (!p) return null;
    sum += (u.inputTokens * p.input + u.outputTokens * p.output) / 1_000_000;
  }
  return sum + searchesOf(usage) * SEARCH_PRICE;
}

/** Web search (13 Dec): $10 per 1,000 searches, billed apart from tokens. */
const SEARCH_PRICE = 0.01;

export function searchesOf(usage: Usage[]): number {
  return usage.reduce((n, u) => n + (u.searches ?? 0), 0);
}

export function dollarsText(d: number): string {
  if (d < 0.01) return "under $0.01";
  return `about $${d.toFixed(2)}`;
}

/** "18k tokens · about $0.09"; without a known price, just the tokens. */
export function usageText(usage: Usage[]): string | null {
  const tokens = usage.reduce((n, u) => n + u.inputTokens + u.outputTokens, 0);
  if (tokens === 0) return null;
  const d = dollarsOf(usage);
  const s = searchesOf(usage);
  const searches = s ? `${s} ${s === 1 ? "search" : "searches"} · ` : "";
  return d === null ? `${searches}${tokensText(tokens)} tokens` : `${searches}${tokensText(tokens)} tokens · ${dollarsText(d)}`;
}

/** The longer line for a hover: input and output apart, and what is not counted. */
export function usageDetail(usage: Usage[]): string {
  const input = usage.reduce((n, u) => n + u.inputTokens, 0);
  const output = usage.reduce((n, u) => n + u.outputTokens, 0);
  const d = dollarsOf(usage);
  const priced = d === null ? "No price for these answers (fake answers or an unknown model)." : "Rough cost from Anthropic's prices.";
  const s = searchesOf(usage);
  const searched = s ? ` ${s} web ${s === 1 ? "search" : "searches"} (about $0.01 each).` : "";
  return `Sent ${input.toLocaleString()} tokens, got ${output.toLocaleString()} tokens back.${searched} ${priced} Chat names and tests are not counted.`;
}

/** Adds one answer's tokens to a chat's total. */
export function addUsage(usage: Usage[], m: {
  model: string | null; inputTokens: number | null; outputTokens: number | null;
  contextInfo?: { search?: { queries: string[] } | undefined } | null;
}): Usage[] {
  if (m.inputTokens === null && m.outputTokens === null) return usage;
  const i = usage.findIndex((u) => u.model === m.model);
  const searches = m.contextInfo?.search?.queries.length ?? 0;
  const add = { inputTokens: m.inputTokens ?? 0, outputTokens: m.outputTokens ?? 0 };
  if (i < 0) return [...usage, { model: m.model, ...add, ...(searches ? { searches } : {}) }];
  return usage.map((u, j) => (j === i
    ? { ...u, inputTokens: u.inputTokens + add.inputTokens, outputTokens: u.outputTokens + add.outputTokens, ...(searches || u.searches ? { searches: (u.searches ?? 0) + searches } : {}) }
    : u));
}
