# Week 2 project: Study tree — RAG over a student's own textbooks

*Draft, 19 Dec 2026. To paste into a Google Doc for submission. Numbers come from `docs/rag-learning-log.md`.*

## One-liner

My RAG app helps **university and competitive-exam students** answer **"teach me this topic" and follow-up
questions, in English, Telugu or Hinglish,** from **their own textbooks (here two OpenStax books, 2,822 pages)**
in **a local study web app** with **98% of cited sentences not contradicted by their page (90% fully supported)**
and **the right page sent to the model for 96% of questions** (89% with the search the app uses today; the
better search is measured and goes in next) — and it says "Not in your material" when the books
don't cover a question.

## What I built

Study tree is a study app: the student adds their textbooks (PDF) and syllabus, the app links each syllabus topic
to pages, and Claude teaches each topic from those pages, citing them like `[Biology p. 412]`. Follow-up
questions search the books afresh. Every answer can be checked against its pages.

For Week 2 I turned it into a measured RAG system. Each retrieval method is built behind a switch, scored on a
labelled test set, and kept only if it wins:

1. A 61-question labelled test set (Step 0).
2. Word search (BM25) + an LLM query rewrite (today's app).
3. Meaning search with embeddings, fused with word search (Step 1).
4. A reranker (Step 2).
5. Smaller chunks, parent-child (Step 3) — tested and **rejected**.
6. An answer check with planted mistakes (Step 5) — **now in the app**.

## The framework

| Field | Decision |
|---|---|
| **Use case** | A student studying for an exam asks to be taught a syllabus topic, or asks a follow-up, inside the study app. The answer must come from *their* books, with page citations. |
| **Corpus** | Any PDF the student adds. Test corpus: OpenStax *Anatomy and Physiology 2e* (1,347 pages) and *Biology 2e* (1,475 pages), English; questions also in Telugu script, romanised Telugu and Hinglish. The student owns the source of truth. |
| **Ingestion + cleaning** | `pdftotext` per page; scanned PDFs detected and refused; the printed page number found so citations match the book; review and quiz pages flagged as "practice" and skipped by search; blank pages skipped before embedding. |
| **Ingestion + freshness** | A book is read once when added, in the background, with progress shown. Textbooks don't change; a new edition is a new book. |
| **Chunking + embedding** | **Whole pages** (≈2,700 characters, usually one section). Paragraph pieces of ~600 characters with headings were tested and lost at every stage (top 3: 48 vs 53). Embeddings: **voyage-4**, 1024 dimensions, normalised, dot product. |
| **Retrieve** | **Best measured (E), going into the app next behind a setting — hybrid:** BM25 word search (with the LLM's textbook terms, weight 0.4) + embedding search, each top 30, fused by **reciprocal rank fusion (k = 60)**, then the top 20 **reranked by Voyage rerank-2.5-lite**. Up to 4 pages go to the model. *The app today uses B: BM25 + the LLM's terms.* Stored on the laptop (PGlite + vector files); exact top-k in TypeScript. |
| **"I don't know" path** | Weak retrieval (embedding similarity < 0.45 and no strong word match) → the model is told no page matched, and the answer must say "Not in your material". 4 of 4 off-topic test questions handled correctly; 0 answerable questions wrongly flagged. |
| **Faithfulness** | Answer check: free rules (cited page was sent; numbers on the cited page) + a Haiku check per cited sentence (yes / partly / no). With check v2 (after the real run's fix): 90% of sentences fully supported, 98% not contradicted (v1: 75% and 99%). |
| **Latency** | Local search: **≈ 10 ms** per question (word 5.6 ms, embedding 1.6 ms, fusion 0.1 ms, median over 61 questions × 5). Network steps (query rewrite, query embedding, rerank, answer) still to be measured — see "Latency". Ceiling set: search ≤ 1 s, first words ≤ 3 s, check ≤ 10 s after the answer, without blocking it. |

## Results

**Retrieval (57 answerable questions, each searching its own book):**

| Method | Right page first | Top 3 | Top 5 | MRR | Right page sent to model |
|---|---|---|---|---|---|
| A. Plain word search | 19 | 34 | 39 | 0.48 | 36 |
| B0. Practice pages skipped | 22 | 36 | 40 | 0.52 | 37 |
| B. + LLM query rewrite (app today) | 37 | 50 | 53 | 0.78 | 51 |
| C. Embeddings only | 40 | 50 | 52 | 0.79 | 51 |
| D. B + C fused (RRF) | 39 | 52 | 54 | 0.81 | 53 |
| **E. D + reranker** | **44** | **53** | **55** | **0.85** | **55** |
| G. Pieces instead of pages, reranked | 36 | 48 | 54 | 0.75 | 51 |

**Answer check, proven with planted mistakes (check v1; v2 results under "Latency"):**

| Mistake planted | Planted | Caught |
|---|---|---|
| Wrong number | 8 | 8 (free rules) |
| Outside fact | 23 | 22 (Haiku "no") |
| Citation moved to another sent page | 23 | ~7 (hardest; some moves are harmless) |
| False alarms on 124 real sentences | – | 1 |

## Prompts

- **Book rules** (added to the system prompt with the pages): teach from these pages; cite each fact's page label
  in square brackets exactly as given; only cite labels from the list; if the pages don't cover something, mark it
  "Not in your material"; answer in the learner's language, keeping technical terms in English.
- **Query rewrite** (Haiku): "List the English textbook terms a word search should look for: the exact technical
  names, common abbreviations…" — turns "why does my heart race when scared?" or a Telugu question into
  textbook words.
- **Answer check** (Haiku, structured output): "For each sentence, say whether its cited pages support what it
  says: yes / partly / no… Judge only against the cited pages, not your own knowledge."

## Iterations and what I learned

1. **The test set came first.** Right pages were labelled from the books' sections, not from search results
   (labelling from search would favour word search). Two draft questions had no answer in the books — writing
   questions before checking the book is how a test set gets wrong keys.
2. **The LLM query rewrite was the biggest single gain** (top 3: 36 → 50), especially for everyday words (6 → 13
   of 14) and mixed language.
3. **Embeddings alone tied the rewrite with no LLM call**, and read Telugu and Hinglish directly. Fused, they
   gained a little (50 → 52).
4. **The reranker fixed the order:** right page first 39 → 44; right page sent 53 → 55.
5. **Smaller chunks lost.** OpenStax pages are already short and focused; and reading the chunks showed two
   flaws in my cutter (table cells read as headings). Lesson: chunk size should match how the book is written —
   and read chunks before embedding them.
6. **Test the checker, not only the answers.** Without planted mistakes, a checker that says "yes" to everything
   looks the same as a good one. "Partly" turned out too noisy to show students; "no" is the useful signal.
7. **Model detail:** Haiku 5.5 rejects a non-default temperature, so structured outputs keep the check's replies
   in shape instead.

## How it maps to the course (Week 1 and Week 2)

| Course idea | In study tree |
|---|---|
| Prompt templates, structured output (Week 1) | Book rules in the system prompt; the answer check uses structured outputs (zod) |
| Chunking (`RecursiveCharacterTextSplitter`) | Whole pages vs 600-character paragraph pieces, measured; pages won |
| Embeddings + vector store | voyage-4, vectors on the laptop, exact top-k |
| Metadata filtering | Topic-linked pages for lessons; practice pages filtered out |
| Hybrid search (`BM25Retriever` + `EnsembleRetriever`, RRF) | The same idea, hand-built: BM25 + embeddings, RRF k = 60 |
| "Other rerankers" | Voyage rerank-2.5-lite, measured: +5 right-page-first |
| Agentic RAG, tool loadout, GraphRAG (Session 2) | Next on the roadmap (each subject or book as a tool; a subject map as GraphRAG) |

**Framework choice:** I built each layer myself in TypeScript (Fastify, PGlite, Claude, Voyage) rather than with
LangChain, so that every choice could be switched and measured on the same test set. LangChain.js and LangGraph
are the next steps: comparing the framework retrievers against mine on the same test set, then agentic RAG.

## How I used AI coding tools

Built with **Claude Code**. My workflow: Claude writes a proposal file first; I approve or change it; then it
builds behind a switch, writes tests (unit, API and Playwright browser tests) and runs the evals. Every paid run
(Haiku terms $0.005, embeddings within the free tier, reranking ≈ $0.03, the answer-check run $0.09) needed my
yes first. I reviewed the test-set answers myself (15 random questions, all correct) before freezing it.

## Latency

Measured 19 Dec on three real lessons (Claude Sonnet 5.5 answering, Haiku 5.5 checking), from the app's own API:

| Step | Cardiac cycle | Glomerular filtration | Synaptic transmission | Ceiling set |
|---|---|---|---|---|
| Search for follow-ups (local part: BM25 + embeddings + fusion; lessons use linked pages) | ≈ 10 ms | ≈ 10 ms | ≈ 10 ms | ≤ 1 s |
| First words of the answer | 4.1 s | 3.7 s | 3.3 s | ≤ 3 s — **missed** |
| Full answer (≈ 3,100–3,700 characters) | 11.6 s | 12.9 s | 11.7 s | streams, so read as it comes |
| Answer check, after the answer | 4.6 s | 5.6 s | 4.7 s | ≤ 10 s, never blocks the answer |

Cost of the three lessons: about $0.10 (Sonnet ≈ 21,000 tokens in, 5,600 out; Haiku check ≈ 20,000 in, 3,300 out).
Lessons use the topic's linked pages, so no query rewrite or rerank happens at answer time; a follow-up question
adds the Haiku query rewrite (and, with E, one embedding and one rerank call) — not timed yet.

**What the real run found (and the fixes):**
1. **A prompt example leaked into an answer.** The book rules give an example citation, "[Heart p. 806]". On the
   cardiac cycle — the very pages that example came from — Sonnet copied "Heart" as the book name, so 14
   sentences cited a label the answer was never given, and the free rule flagged all 14. The content was right;
   the label was wrong. **Fixed:** the example is now built from the real first page label. Re-run: 13 citations,
   all real labels, **0 marks** (was 14).
2. **The checker contradicted itself.** One "no" came with the reason "…so this is supported. Verdict corrected".
   The check's output listed the verdict *before* the reason, so the model committed before thinking. **Fixed:**
   reason first, then verdict. Planted-mistakes test re-run ($0.065):

   | | Check v1 | Check v2 (reason first) |
   |---|---|---|
   | Wrong numbers, Haiku "no" | 2 of 8 | **5 of 8** |
   | Moved citations, Haiku "no" | 6 of 23 | **9 of 23** |
   | Outside facts, Haiku "no" | 22 of 23 | 22 of 23 |
   | Real sentences fully supported | 93 of 124 | **112 of 124** |
   | "No" on real sentences | 1 | 2 (both arguably fair) |
3. Synaptic transmission: no marks; every sentence supported.

Lesson: run the real thing, not only the test set. Both problems were invisible in the test runs.

## Links

- Code: github.com/yskumardwh/study-tree (learning log: `docs/rag-learning-log.md`)
- Demo video: *(link)*
