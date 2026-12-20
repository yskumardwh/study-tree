import { createHash } from "node:crypto";
import { words } from "../search.ts";

/**
 * Meaning search for the retrieval test set (RAG learning, Step 1, 18 Dec 2026).
 * An embedder turns text into a vector (a list of numbers for its meaning). Pages whose vectors point the same way as
 * the question's vector are about the same thing. Voyage's vectors have length 1, so the dot product equals cosine
 * similarity: multiply the two lists number by number and add up.
 */

export type InputKind = "query" | "document";

/** For the app (Part B, 19 Dec): a question can't wait for retries, so it gives a time limit and no retries. */
export interface CallOptions {
  signal?: AbortSignal;
  /** How many times to try again after "too many requests" or a passing fault. Default 6 (batch scripts). */
  retries?: number;
}

export interface Embedder {
  /** Stored with every vector, so vectors from two models are never mixed. */
  readonly model: string;
  readonly dims: number;
  embed(texts: string[], kind: InputKind, opts?: CallOptions): Promise<{ vectors: Float32Array[]; tokens: number }>;
}

/** Reorders candidate texts by how well each answers the query. */
export interface Reranker {
  readonly model: string;
  rerank(query: string, documents: string[], opts?: CallOptions): Promise<{ order: { index: number; score: number }[]; tokens: number }>;
}

/** Voyage AI through MongoDB Atlas (the Atlas Embedding and Reranking API). Needs VOYAGE_API_KEY. */
export class VoyageEmbedder implements Embedder {
  readonly dims = 1024;
  constructor(
    readonly model = "voyage-4",
    private readonly key = process.env.VOYAGE_API_KEY ?? "",
    private readonly url = process.env.VOYAGE_URL ?? "https://ai.mongodb.com/v1/embeddings",
  ) {
    if (!key) throw new Error("VOYAGE_API_KEY is not set. Add it to the .env file at the repo root.");
  }

  async embed(texts: string[], kind: InputKind, opts: CallOptions = {}): Promise<{ vectors: Float32Array[]; tokens: number }> {
    // Retries with a growing wait when the service says "too many requests" or has a passing fault.
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(this.url, {
        method: "POST",
        ...(opts.signal ? { signal: opts.signal } : {}),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` },
        body: JSON.stringify({ input: texts, model: this.model, input_type: kind, output_dimension: this.dims }),
      });
      if (res.ok) {
        const body = (await res.json()) as { data: { embedding: number[]; index: number }[]; usage: { total_tokens: number } };
        const vectors = new Array<Float32Array>(texts.length);
        for (const d of body.data) vectors[d.index] = Float32Array.from(d.embedding);
        return { vectors, tokens: body.usage.total_tokens };
      }
      if ((res.status === 429 || res.status >= 500) && attempt < (opts.retries ?? 6)) {
        const wait = 2000 * 2 ** attempt;
        console.log(`Voyage said ${res.status}; waiting ${wait / 1000}s and trying again`);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      throw new Error(`Voyage error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
  }
}

/**
 * A free stand-in for testing the plumbing: each word is hashed to a few positions, so texts sharing words point the
 * same way. It knows nothing about meaning, so its scores say nothing about embeddings.
 */
export class FakeEmbedder implements Embedder {
  readonly model = "fake";
  constructor(readonly dims = 256) {}

  async embed(texts: string[]): Promise<{ vectors: Float32Array[]; tokens: number }> {
    return { vectors: texts.map((t) => this.one(t)), tokens: 0 };
  }

  private one(text: string): Float32Array {
    const v = new Float32Array(this.dims);
    for (const w of words(text)) {
      const h = createHash("sha1").update(w).digest();
      for (let i = 0; i < 3; i++) v[h.readUInt16BE(i * 2) % this.dims]! += h[10 + i]! % 2 ? 1 : -1;
    }
    return normalise(v);
  }
}

export function normalise(v: Float32Array): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const len = Math.sqrt(sum);
  if (len > 0) for (let i = 0; i < v.length; i++) v[i]! /= len;
  return v;
}

export function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error(`vector sizes differ: ${a.length} and ${b.length}`);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** The k items most similar to the query vector, best first. Exact search: every vector is compared. */
export function topK<T>(query: Float32Array, items: { item: T; vector: Float32Array }[], k: number): { item: T; score: number }[] {
  return items
    .map(({ item, vector }) => ({ item, score: dot(query, vector) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/**
 * Reciprocal rank fusion: each ranked list gives a key 1 / (k + its place), counting from 1. Keys high in several
 * lists win. k = 60 is the usual value (ICMR's project used it too). Only places matter, so lists whose scores are on
 * different scales (word search, cosine similarity) can be merged.
 */
export function fuse(lists: string[][], k = 60): { key: string; score: number }[] {
  const total = new Map<string, number>();
  for (const list of lists) list.forEach((key, i) => total.set(key, (total.get(key) ?? 0) + 1 / (k + i + 1)));
  return [...total].map(([key, score]) => ({ key, score })).sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}

/** Keeps at most `cap` keys from any one group (book), in order. */
export function capPerGroup<T extends { key: string }>(ranked: T[], group: (key: string) => string, cap: number): T[] {
  const seen = new Map<string, number>();
  return ranked.filter((r) => {
    const g = group(r.key);
    const n = seen.get(g) ?? 0;
    seen.set(g, n + 1);
    return n < cap;
  });
}

/**
 * A reranker reads the question and each candidate page together and scores how well the page answers it (RAG
 * learning, Step 2). Slower and dearer per page than comparing vectors, so it only reorders a short list.
 */
export class VoyageReranker implements Reranker {
  constructor(
    readonly model = "rerank-2.5-lite",
    private readonly key = process.env.VOYAGE_API_KEY ?? "",
    private readonly url = process.env.VOYAGE_RERANK_URL ?? "https://ai.mongodb.com/v1/rerank",
  ) {
    if (!key) throw new Error("VOYAGE_API_KEY is not set. Add it to the .env file at the repo root.");
  }

  /** Returns every document's place in `documents` with its score, best first. */
  async rerank(query: string, documents: string[], opts: CallOptions = {}): Promise<{ order: { index: number; score: number }[]; tokens: number }> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(this.url, {
        method: "POST",
        ...(opts.signal ? { signal: opts.signal } : {}),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` },
        body: JSON.stringify({ query, documents, model: this.model, truncation: true }),
      });
      if (res.ok) {
        const body = (await res.json()) as { data: { index: number; relevance_score: number }[]; usage: { total_tokens: number } };
        const order = body.data.map((d) => ({ index: d.index, score: d.relevance_score })).sort((a, b) => b.score - a.score);
        return { order, tokens: body.usage.total_tokens };
      }
      if ((res.status === 429 || res.status >= 500) && attempt < (opts.retries ?? 6)) {
        const wait = 2000 * 2 ** attempt;
        console.log(`Voyage said ${res.status}; waiting ${wait / 1000}s and trying again`);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      throw new Error(`Voyage rerank error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
  }
}

/**
 * A free stand-in reranker for tests: scores each document by how many of the query's words it contains. Like
 * FakeEmbedder, it says nothing about real reranking quality.
 */
export class FakeReranker implements Reranker {
  readonly model = "fake-rerank";
  async rerank(query: string, documents: string[]): Promise<{ order: { index: number; score: number }[]; tokens: number }> {
    const q = new Set(words(query));
    const order = documents
      .map((d, index) => ({ index, score: words(d).filter((w) => q.has(w)).length / Math.max(1, q.size) }))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    return { order, tokens: 0 };
  }
}
