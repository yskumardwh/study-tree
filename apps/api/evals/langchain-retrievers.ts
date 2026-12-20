import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ChatAnthropic } from "@langchain/anthropic";
import { MemoryVectorStore } from "@langchain/classic/vectorstores/memory";
import { EnsembleRetriever } from "@langchain/classic/retrievers/ensemble";
import { ContextualCompressionRetriever } from "@langchain/classic/retrievers/contextual_compression";
import { MultiQueryRetriever } from "@langchain/classic/retrievers/multi_query";
import { HydeRetriever } from "@langchain/classic/retrievers/hyde";
import { BM25Retriever } from "@langchain/community/retrievers/bm25";
import { BaseCache } from "@langchain/core/caches";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import { Document } from "@langchain/core/documents";
import { Embeddings } from "@langchain/core/embeddings";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult, Generation } from "@langchain/core/outputs";
import type { BaseRetriever } from "@langchain/core/retrievers";
import { BaseDocumentCompressor } from "@langchain/core/retrievers/document_compressors";
import { PromptTemplate } from "@langchain/core/prompts";
import { PAGE_CHARS } from "../src/book.ts";
import type { Embedder, Reranker } from "../src/retrieval/vectors.ts";
import { RETRIEVAL_DIR, type Question } from "../src/retrieval/common.ts";
import type { PageRef } from "../src/smart-search.ts";
import { NotCached, PRICES, logSpend, type Bench } from "../src/retrieval/bench.ts";

/**
 * R3 (19 Dec 2026): LangChain.js retrievers on the same test questions, books and saved Voyage vectors as ours.
 * Proposal: C:\dev\proposals\2026-12-19-study-tree-r3-langchain-retrievers.md. Built the framework's way, with three
 * small adapters: our saved vectors as a LangChain vector store, our (cached) embedder as LangChain Embeddings, and
 * our (cached) Voyage reranker as a document compressor (LangChain.js has no Voyage reranker). Haiku's replies for
 * MultiQuery and HyDE are kept in a file cache, so a rerun is free.
 */

export type LcMethod =
  | "lc-bm25" | "lc-ensemble" | "lc-ensemble-rerank"
  | "lc-multiquery" | "lc-multiquery-rerank" | "lc-hyde" | "lc-hyde-rerank";

/** Pages sent to Claude, as in the app; how many each list fetches before fusing or reranking, as in ours. */
const SENT = 4;
const FETCH = 30;
const RERANK_POOL = 20;

/** Our embedder (question vectors saved; new texts bought only with --yes) as LangChain Embeddings. */
class BenchEmbeddings extends Embeddings {
  constructor(private readonly embedder: Embedder) {
    super({});
  }
  async embedQuery(text: string): Promise<number[]> {
    return Array.from((await this.embedder.embed([text], "query")).vectors[0]!);
  }
  async embedDocuments(): Promise<number[][]> {
    throw new Error("Pages are not embedded again: their saved vectors are added to the store.");
  }
}

/** Our Voyage reranker as a LangChain document compressor: the best SENT of the first `pool` documents. */
export class VoyageRerankCompressor extends BaseDocumentCompressor {
  constructor(private readonly reranker: Reranker, private readonly pool = RERANK_POOL) {
    super();
  }
  async compressDocuments(documents: Document[], query: string): Promise<Document[]> {
    // Pages with no text (pictures only) can come from BM25's list; Voyage refuses an empty document.
    const pool = documents.filter((d) => d.pageContent.trim()).slice(0, this.pool);
    const r = await this.reranker.rerank(query, pool.map((d) => d.pageContent.slice(0, PAGE_CHARS)));
    return r.order.slice(0, SENT).map((o) => pool[o.index]!);
  }
}

/** LangChain's model cache, kept in a file: the prompt and model as the key, the reply's text as the value. */
export class FileCache extends BaseCache {
  private readonly saved: Record<string, string>;
  constructor(private readonly file: string) {
    super();
    this.saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
  }
  private key(prompt: string, llmKey: string): string {
    return `${llmKey.length}:${prompt}`;
  }
  async lookup(prompt: string, llmKey: string): Promise<Generation[] | null> {
    const text = this.saved[this.key(prompt, llmKey)];
    return text === undefined ? null : [{ text, message: new AIMessage(text) } as Generation];
  }
  async update(prompt: string, llmKey: string, value: Generation[]): Promise<void> {
    // An empty reply is never saved: it would be read back as a real one on every rerun.
    if (!value[0]?.text?.trim()) return;
    this.saved[this.key(prompt, llmKey)] = value[0].text;
    writeFileSync(this.file, JSON.stringify(this.saved, null, 1));
  }
}

/** Haiku through LangChain: answers from the cache; a real call only when paid, and its cost goes in the spend log. */
export class PaidHaiku extends ChatAnthropic {
  /** fileCache: LangChain's text cache (R3). Off for R4: it keeps only the reply's text, not its tool calls. */
  constructor(private readonly paid: boolean, fileCache = true) {
    // Thinking off on purpose: LangChain sends no thinking setting unless one is given, Haiku 5.5 then thinks by
    // default, and on long questions its thinking used all 800 tokens and the reply text came back empty (36 of 57).
    super({ model: "claude-haiku-5-5", maxTokens: 800, thinking: { type: "disabled" }, ...(fileCache ? { cache: new FileCache(`${RETRIEVAL_DIR}/evals/lc-haiku-cache.json`) } : {}) });
  }
  override async _generate(messages: BaseMessage[], options: this["ParsedCallOptions"], runManager?: CallbackManagerForLLMRun): Promise<ChatResult> {
    if (!this.paid) throw new NotCached("A Haiku rewrite");
    const r = await super._generate(messages, options, runManager);
    const u = (r.llmOutput?.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
    logSpend("Haiku rewrite (LangChain)", (u.input_tokens ?? 0) * PRICES.haikuIn + (u.output_tokens ?? 0) * PRICES.haikuOut);
    return r;
  }
}

/** The retrievers for one book, built once. */
interface BookRetrievers {
  bm25: BM25Retriever;
  store: MemoryVectorStore;
}

export function langchainLab(bench: Bench, paid: boolean) {
  const { pages, vectors, embedder, reranker } = bench.lab;
  const embeddings = new BenchEmbeddings(embedder);
  const built = new Map<string, Promise<BookRetrievers>>();
  const forBook = (book: string): Promise<BookRetrievers> => {
    if (!built.has(book)) {
      built.set(book, (async () => {
        const docs = pages[book]!.map((p) => new Document({ pageContent: p.text, metadata: { ref: p.ref } }));
        const byRef = new Map(docs.map((d) => [d.metadata.ref as string, d]));
        const store = new MemoryVectorStore(embeddings);
        const saved = vectors[book]!.filter((v) => byRef.has(v.item));
        await store.addVectors(saved.map((v) => Array.from(v.vector)), saved.map((v) => byRef.get(v.item)!));
        return { bm25: BM25Retriever.fromDocuments(docs, { k: FETCH }), store };
      })());
    }
    return built.get(book)!;
  };
  const haiku = new PaidHaiku(paid);
  // HyDE with no prompt sends the bare question, so the model answers it rather than writing a page: the method's idea
  // only happens with a prompt like this one.
  const hydePrompt = PromptTemplate.fromTemplate(
    "Write a short textbook passage, about 120 words, that answers this question, in the style of a physiology or biology textbook. Only the passage.\n\nQuestion: {question}\n\nPassage:",
  );
  const rerank = (base: BaseRetriever, pool = RERANK_POOL) =>
    new ContextualCompressionRetriever({ baseCompressor: new VoyageRerankCompressor(reranker, pool), baseRetriever: base });

  async function find(q: Question, method: LcMethod): Promise<{ refs: PageRef[]; weak: boolean; ms: number }> {
    const { bm25, store } = await forBook(q.book);
    const meaning = store.asRetriever(FETCH);
    const ensemble = () => new EnsembleRetriever({ retrievers: [bm25, meaning], weights: [0.5, 0.5] });
    const retriever: BaseRetriever = {
      "lc-bm25": () => bm25,
      "lc-ensemble": ensemble,
      "lc-ensemble-rerank": () => rerank(ensemble()),
      "lc-multiquery": () => MultiQueryRetriever.fromLLM({ llm: haiku, retriever: store.asRetriever(10) }),
      // MultiQuery's union of three lists has no order of its own, so the reranker reads all of it (up to 30).
      "lc-multiquery-rerank": () => rerank(MultiQueryRetriever.fromLLM({ llm: haiku, retriever: store.asRetriever(10) }), 30),
      "lc-hyde": () => new HydeRetriever({ vectorStore: store, llm: haiku, k: 10, promptTemplate: hydePrompt }),
      "lc-hyde-rerank": () => rerank(new HydeRetriever({ vectorStore: store, llm: haiku, k: RERANK_POOL, promptTemplate: hydePrompt })),
    }[method]();
    const started = performance.now();
    const docs = await retriever.invoke(q.q);
    const ms = performance.now() - started;
    const refs = [...new Set(docs.map((d) => d.metadata.ref as string))].slice(0, SENT);
    return { refs, weak: false, ms };
  }
  return { find };
}
