# Week 2 project: Study tree — RAG over a student's own textbooks

*Draft, updated 19 Dec 2026 (late). To paste into a Google Doc for submission. Numbers come from `docs/rag-learning-log.md`.*

## One-liner

My RAG app helps **university and competitive-exam students** answer **"teach me this topic" and follow-up
questions, in English, Telugu or Hinglish,** from **their own textbooks (here two OpenStax books, 2,822 pages)**
in **a local study web app** with **the right page sent to the model for 95% of test questions (54 of 57),
98% of cited sentences not contradicted by their page, and first words in 1.3–3 seconds on follow-ups** — and it
says "Not in your material" when the books don't cover a question. Students can also **write an exam answer and
have each point checked against their book** (29 of 30 planted mistakes caught, no false alarms, in about 8 seconds).

## What I built

Study tree is a study app: the student adds their textbooks (PDF) and syllabus, the app links each syllabus topic
to pages, and Claude teaches each topic from those pages, citing them like `[Biology p. 412]`. Follow-up
questions search the books afresh. Every answer is checked against its pages.

For Week 2 I turned it into a measured RAG system. Each method is built behind a switch, scored on a labelled
test set, and kept only if it wins:

1. A 61-question labelled test set (Step 0).
2. Word search (BM25) + an LLM query rewrite (the starting point).
3. Meaning search with embeddings, fused with word search (Step 1).
4. A reranker (Step 2).
5. Smaller chunks, parent-child (Step 3) — tested and **rejected**.
6. An answer check, proven with planted mistakes (Step 5) — **in the app**.
7. **Hybrid search + reranker in the app** ("smarter search", behind a setting) — **in the app, on**.
8. **Tracing (LangSmith) and eval suites (promptfoo)** — which found two more improvements, both measured and kept.
9. **Check my answer**, a LangGraph graph: a student's answer split into claims, each claim found and checked in
   their book — **in the app, behind a switch**.

## The framework

| Field | Decision |
|---|---|
| **Use case** | A student studying for an exam asks to be taught a syllabus topic, asks a follow-up, or writes an exam answer to check, inside the study app. Everything must come from *their* books, with page citations. |
| **Corpus** | Any PDF the student adds. Test corpus: OpenStax *Anatomy and Physiology 2e* (1,347 pages) and *Biology 2e* (1,475 pages), English; questions also in Telugu script, romanised Telugu and Hinglish. The student owns the source of truth. |
| **Ingestion + cleaning** | `pdftotext` per page; scanned PDFs detected and refused; the printed page number found so citations match the book; review and quiz pages flagged as "practice" and skipped by search; blank pages skipped before embedding. |
| **Ingestion + freshness** | A book is read once when added, in the background, with progress shown. With smarter search on, it is embedded as soon as it is read (once; the vectors are kept per model). Textbooks don't change; a new edition is a new book. |
| **Chunking + embedding** | **Whole pages** (≈2,700 characters, usually one section). Paragraph pieces of ~600 characters with headings were tested and lost at every stage (top 3: 48 vs 53). Embeddings: **voyage-4**, 1024 dimensions, normalised, dot product. Up to 6,000 characters of a page go to the model (4,000 hid the end of 13% of pages — found by the evals). |
| **Retrieve** | **In the app (smarter search, on):** BM25 word search + embedding search, each top 30, fused by **reciprocal rank fusion (k = 60)**, then the top 20 **reranked by Voyage rerank-2.5-lite**. Up to 4 pages go to the model. The LLM query rewrite is dropped when smarter search is on (it cost 1.4–3.4 s and gained one question of 57). Vectors on the laptop (PGlite); exact top-k in TypeScript. If Voyage is slow (3 s limit) or a book isn't prepared, it falls back to word search + the rewrite, and says so. |
| **"I don't know" path** | Weak retrieval (embedding similarity < 0.45 and no strong word match) → the model is told the pages may not cover it, and the answer must say "Not in your material". 4 of 4 off-topic test questions handled; 0 answerable questions wrongly flagged. |
| **Faithfulness** | Answer check on every lesson: free rules (cited page was sent; numbers on the cited page) + a Haiku check per cited sentence, reason before verdict. 90% of sentences fully supported, 98% not contradicted. A Haiku judge also scores whole lessons (correct, clear, outside material); it is trusted only once it agrees with a subject expert on 8 of 10. |
| **Latency** | Measured from LangSmith traces of real questions: search ≈ 0.5 s; **first words of a follow-up 1.3–3.0 s** (was 2.5–6.3 s before the rewrite was dropped); a Sonnet lesson's first words 3.3–4.1 s (missed the 3 s ceiling); the answer check runs after the answer and never blocks it. |

## Results

**Retrieval (57 answerable questions, each searching its own book):**

| Method | Right page first | Top 3 | Top 5 | MRR | Right page sent to model |
|---|---|---|---|---|---|
| A. Plain word search | 19 | 34 | 39 | 0.48 | 36 |
| B0. Practice pages skipped | 22 | 36 | 40 | 0.52 | 37 |
| B. + LLM query rewrite | 37 | 50 | 53 | 0.78 | 51 |
| C. Embeddings only | 40 | 50 | 52 | 0.79 | 51 |
| D. B + C fused (RRF) | 39 | 52 | 54 | 0.81 | 53 |
| **E. D + reranker** | **44** | **53** | **55** | **0.85** | **55** |
| G. Pieces instead of pages, reranked | 36 | 48 | 54 | 0.75 | 51 |
| **E without the rewrite (the app now)** | **44** | **53** | – | – | **54** |

**Answer check, proven with planted mistakes (check v2, reason before verdict):**

| Mistake planted | Planted | Caught |
|---|---|---|
| Wrong number | 8 | 8 (free rules); Haiku "no" on 5 |
| Outside fact | 23 | 23; Haiku "no" on 22 |
| Citation moved to another sent page | 23 | 17 (hardest; some moves are harmless) |
| Real lessons with no false alarm | 24 | 22 |

**Check my answer (new, LangGraph), planted mistakes in student-style answers** — 6 anatomy topics; Sonnet wrote
a correct answer per topic, then five copies with one planted mistake each:

| | Target | v1 | v2 | v4 (in the app) |
|---|---|---|---|---|
| Planted mistakes caught | ≥ 80% | 28 of 30 | 30 of 30 | **29 of 30** |
| Correct claims wrongly marked red | ≤ 1 in 20 | 0 of 73 | 1 of 79 | **0 of 74** |
| Time for a check (median) | – | 16 s | 16 s | **8.2 s** |

v1 missed two swapped causes, and the results showed why: the step that splits the answer into claims had quietly
*corrected* the student ("remodeling leads to injury" became "is triggered by injury"), so the check saw a correct
claim. v2 tells the split never to correct the student, and shows the check the student's own words.
Traces then showed one check call for all claims took 8–12 s of the 16, so v3/v4 check claims in groups of 3, all
at once: half the time, for $0.0047 a check instead of $0.0031. The one remaining miss is a fully reversed cause
written in the page's own words — Haiku's reason quoted the page correctly and still called it supported. Noted as
a known weakness rather than chased with more prompt changes.

## Prompts

- **Book rules** (added to the system prompt with the pages): teach from these pages; cite each fact's page label
  in square brackets exactly as given (the example label is built from the real first page); only cite labels
  from the list; if the pages don't cover something, mark it "Not in your material"; answer in the learner's
  language, keeping technical terms in English.
- **Query rewrite** (Haiku, word search only): "List the English textbook terms a word search should look for…"
  — turns "why does my heart race when scared?" or a Telugu question into textbook words.
- **Answer check** (Haiku, structured output): "For each sentence, first give a short reason: what its cited pages
  say about it… Then the verdict: yes / partly / no… Judge only against the cited pages, not your own knowledge."
- **Check my answer** (Haiku, three structured calls): *split* — "a claim is one statement of fact… copy the
  student's exact words… never correct the student"; *check* — "supported / contradicts / not in book, with the
  page and the page's own words… a true fact the pages don't contain is not in book"; *shape* — two to four points
  on the answer's structure for that exam, no marks.

## Iterations and what I learned

1. **The test set came first.** Right pages were labelled from the books' sections, not from search results
   (labelling from search would favour word search). Two draft questions had no answer in the books.
2. **The LLM query rewrite was the biggest single gain** (top 3: 36 → 50), especially for everyday words (6 → 13
   of 14) and mixed language.
3. **Embeddings alone tied the rewrite with no LLM call**, and read Telugu and Hinglish directly. Fused and
   reranked, right page first went 37 → 44.
4. **Smaller chunks lost.** OpenStax pages are already short and focused. Lesson: chunk size should match how the
   book is written — and read chunks before embedding them.
5. **Test the checker, not only the answers.** Without planted mistakes, a checker that says "yes" to everything
   looks the same as a good one.
6. **Run the real thing.** The first real lessons found two bugs the test set couldn't: a prompt's example
   citation copied into an answer (14 false marks), and a checker that gave its verdict before its reason and
   then contradicted itself. Both fixed and re-measured.
7. **Traces show where the time goes; evals show what removing it costs.** LangSmith showed the query rewrite was
   the longest wait before every follow-up (1.4–3.4 s). The eval showed that with hybrid search it gained only
   one question. Dropped: follow-ups now start in 1.3–3 s.
8. **Evals find what you weren't looking for.** The suite showed pages were cut at 4,000 characters, hiding the
   end of 13% of pages (an answer sat at character 4,168). Raised to 6,000; the app now matches the bench.
9. **An LLM judge needs a human reference — from someone who knows the subject.** The Haiku judge found every
   lesson only "mostly" clear (terms used without explanation), but it stays "not yet trusted" until a
   physiology student's marks agree with it.
10. **An eval is only trusted once it reproduces numbers you already know.** The promptfoo suites first reproduced
    the old results exactly; graders have their own unit tests.

## How it maps to the course (Week 1 and Week 2)

| Course idea | In study tree |
|---|---|
| Prompt templates, structured output (Week 1) | Book rules in the system prompt; the checks use structured outputs (zod), reason before verdict |
| Chunking (`RecursiveCharacterTextSplitter`) | Whole pages vs 600-character paragraph pieces, measured; pages won |
| Embeddings + vector store | voyage-4, vectors on the laptop, exact top-k |
| Metadata filtering | Topic-linked pages for lessons; practice pages filtered out |
| Hybrid search (`BM25Retriever` + `EnsembleRetriever`, RRF) | The same idea, hand-built and now in the app: BM25 + embeddings, RRF k = 60 |
| "Other rerankers" | Voyage rerank-2.5-lite, measured: +5 right-page-first |
| Tracing / observability (LangSmith) | Every answer traced: find pages, smarter search, each Claude call with tokens, the answer check |
| Evaluation, LLM-as-judge | promptfoo suites (`pnpm eval`): search, answer check, teaching judge, check my answer; each run compared with the last |
| LangGraph | Check my answer: split → find (one task per claim, in parallel) and shape feedback → check → combine |
| Agentic RAG, tool loadout, GraphRAG (Session 2) | Next on the roadmap (each subject or book as a tool; a subject map as GraphRAG) |

**Framework choice:** I built the retrieval layers myself in TypeScript (Fastify, PGlite, Claude, Voyage) so every
choice could be switched and measured on the same test set. I used frameworks where they earn their place:
LangSmith for traces, promptfoo for evals, and LangGraph for Check my answer, whose steps, branch and per-claim
parallel work fit a graph. Next: LangChain.js retrievers compared against mine on the same test set.

## How I used AI coding tools

Built with **Claude Code**. My workflow: Claude writes a proposal file first; I approve or change it; then it
builds behind a switch, writes tests (unit, API and Playwright browser tests) and runs the evals. Every paid run
needed my yes first, with an estimate; the eval command now prints what each run actually spent. All model and
embedding spend for the two weeks: about $1. I reviewed the test-set answers myself (15 random questions, all
correct) before freezing it.

## Latency

**Follow-up questions** (LangSmith traces of real questions, smarter search on):

| | Before (with the rewrite) | After (rewrite dropped) |
|---|---|---|
| Query rewrite (Haiku) | 1.4–3.4 s | – |
| Search (embed + fuse + rerank) | ≈ 0.5 s (1.7 s the first time: loading 1,081 page vectors) | ≈ 0.5 s |
| First words of the answer | 2.5–6.3 s | **1.3–3.0 s** |

**Lessons** (Claude Sonnet 5.5 teaching from the topic's linked pages, no search at answer time):

| Step | Cardiac cycle | Glomerular filtration | Synaptic transmission | Ceiling set |
|---|---|---|---|---|
| First words | 4.1 s | 3.7 s | 3.3 s | ≤ 3 s — **missed** |
| Full answer (≈ 3,100–3,700 characters) | 11.6 s | 12.9 s | 11.7 s | streams, so read as it comes |
| Answer check, after the answer | 4.6 s | 5.6 s | 4.7 s | ≤ 10 s, never blocks the answer |

**Check my answer:** 16 s at first (median); the traces showed one check call for all claims took 8–12 s of it.
Checking claims in groups of 3, all at once, brought it to **8.2 s** (slowest 11.5 s), about half a cent a check,
with the steps counted on screen as each group finishes.

## Links

- Code: github.com/yskumardwh/study-tree (learning log: `docs/rag-learning-log.md`)
- Demo video: *(link)*
