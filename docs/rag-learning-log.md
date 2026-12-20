# RAG learning log (study tree)

*One entry per step: what was tried, the scores before and after, what surprised us, what we'd do differently, and CV lines. Study tree is being used to learn retrieval-augmented generation step by step: each new method is built behind a switch, measured on a labelled test set, and kept only if it wins.*

**Where things are**
- Test set (questions and right pages): `apps/api/src/retrieval/set-v1.json`
- Scripts: `apps/api/src/retrieval/` (run from `apps/api` with `npx tsx src/retrieval/<script>.ts`)
- Books, page texts and the check sheet: `data/retrieval-set/` (git-ignored: the PDFs are large and the page texts are the books' own words)

**The steps:** 0 test set · 1 meaning search (embeddings) · 1b Pinecone comparison (optional) · 2 reranking · 3 smarter chunks · 4 built-in citations · 5 answer check · 6 across languages · 7 agentic search.

## Step 0: retrieval test set (started 18 Dec 2026)

**What was done**
- Read both test books whole, the same way study tree reads PDFs: OpenStax Anatomy and Physiology 2e (1,347 pages) and Biology 2e (1,475 pages). That's 2,822 pages, against 161 in the 16 Dec check.
- Built a section map for each book from its running headers (`section-map.ts` writes `data/retrieval-set/books/<book>/toc.txt`).
- Wrote 61 questions in 8 kinds: textbook terms 13, everyday words 14, mixed language 10 (Telugu script, romanised Telugu, Hinglish), short forms 7, two places 6, figures and tables 5, both books 2, not in the book 4.
- Labelled the right pages from each book's own sections and by reading the pages, **not** from search results. Labelling from search would quietly favour word search.
- A validator (`check-sheet.ts`) checks every right page exists, isn't a practice page, and belongs to the right book. It caught one mistake: biology page 1219 was a chapter summary.

**Surprises so far**
- Two first-draft questions had no clear answer in the books ("why can't antibiotics cure a cold?", "why does bread dough rise?"). Writing a question first and only then checking the book is how a test set gets wrong keys. They were replaced.
- Biology 2e is CC BY-NC-SA, not CC BY as first assumed. That's fine for private tests, and it's why only questions and page numbers are committed, never the book text.
- The not-in-the-book questions have near misses on purpose: "paracetamol dose" against a biology page that names acetaminophen, and "refrigerator" against an anatomy page with a fridge magnet.

**Founder's check (18 Dec):** all 15 randomly picked questions marked correct. The set is frozen as v1.

**The runner** (`run.ts`) scores each method per question kind: right page first, in the top 3, in the top 5, MRR, and **sent to Claude**. That last one copies the app's real rule: it sends up to 4 pages, each scoring at least 35% of the best (`SEARCH_PAGES`, `SEARCH_SHARE` in `book.ts`), not a fixed top 5. Each question searches its own book; a second pass searches both books together.

**Scores, 18 Dec (57 answerable questions, own book):**

| Method | First | Top 3 | Top 5 | MRR | Sent to Claude | Places found | Both books: top 3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A. Plain word search | 19 | 34 | 39 | 0.48 | 36 | 41/63 | 31 |
| B0. Practice pages skipped | 22 | 36 | 40 | 0.52 | 37 | 43/63 | 34 |
| **B. Today's app (B0 + Haiku terms)** | **37** | **50** | **53** | **0.78** | **51** | **56/63** | **47** |

**What the numbers say**
- **The test is now hard enough.** The old 21-question set was 21/21 in the top 3; this one is 36/57 without Haiku. There's room to see gains.
- **Word search is strong on textbook words, weak on everything else.** B0 by kind, top 3: textbook terms 12/13, figures and tables 5/5, short forms 5/7, but everyday words 6/14 and mixed language 3/10. Telugu-script questions find nothing at all, because no Telugu word is in an English book.
- **Skipping practice pages helps a little** (34 → 36 top 3). In method A, the dicrotic notch question had two quiz pages above the teaching page.
- **Searching both books together costs 2 questions** in the top 3 (36 → 34): the other book sometimes crowds the right pages out.
- **The not-in-the-book questions can't be told apart by score without Haiku.** Their best scores (8.4–11.6) sit inside the range of real questions (median 13.4).

**Method B, 18 Dec (Haiku terms bought once for $0.0047, saved in `data/retrieval-set/terms-v1.json`)**
- **Haiku's rewrite is the biggest single gain: top 3 from 36 to 50 of 57**, MRR 0.52 → 0.78. By kind, top 3: textbook terms 13/13, everyday words 6 → 13/14, short forms 7/7, figures 5/5, mixed language 3 → 6/10 (9/10 in the top 5).
- **The baseline embeddings must beat is B: 50/57 in the top 3, 51 sent to Claude.** That's a high bar, so Step 1 has to win on the weak spots, not the average.
- **Weak spots left:** mixed language puts the right page first only 3/10 times (Haiku's terms pull in neighbouring pages); two-place questions find both places in the top 5 for 7 of 12 places; searching both books drops 3 (50 → 47).
- **A "not in the book" cut-off starts to look possible with B.** Not-in-book best scores were 8.4–14.9; the lowest real question scored 13.1 and the median 31.0. A cut-off near 15 would catch all four, at the cost of one or two real questions. Step 5 sets it properly.
- **Haiku answered the not-in-book questions with confident terms** ("maximum daily dose, 4 grams" for paracetamol). The terms are only used for search, so no harm here, but it's a reminder that the rewrite step doesn't know what's in the books.

**Known gaps in the v1 key (to fix in v2, not now)**
- b17 (photosynthesis vs respiration): biology pages 227 and 250 compare the two directly but aren't in the key.
- x02 (blood pressure regulation): anatomy page 1183 (renin–angiotensin) and biology page 1105 (ADH) also teach part of it.
- Both were found *because* word search returned them, so adding them now would tilt the test toward word search. They count against every method equally, so comparisons stay fair.

**CV lines (draft):** Built a 61-question labelled retrieval test set over 2,822 textbook pages in two subjects, covering 8 question kinds including Telugu and Hinglish, with automated key validation. Built a scoring runner that measures hit rate, MRR and the pages an app actually sends to the model; word search alone found the right page in the top 3 for 36 of 57 questions; adding an LLM query rewrite raised it to 50 of 57.

## Step 1: meaning search (embeddings), 18 Dec 2026

**What was built:** `vectors.ts` (Voyage embedder through MongoDB Atlas, a fake embedder for free tests, dot product, top-k, reciprocal rank fusion), `vector-store.ts` (vectors in files named by model and size, so two models never mix) and `embed-books.ts` (embeds every teaching page once, saves after each batch, resumes without paying twice, checks the counts). The runner gained **C** (meaning search: question vector against every page vector) and **D** (B and C merged by reciprocal rank fusion, k = 60, each fetching 30 pages).

**The run:** `voyage-4`, 1,024 numbers per page, 2,406 teaching pages (the four blank cover pages are skipped: Voyage refuses empty text). 1,424,378 tokens for the pages and 728 for the 61 questions: about $0.086 at list price, inside the 200 million free tokens. Searching all 2,406 vectors in plain TypeScript takes a few milliseconds, so no vector database is needed at this size.

**Scores (57 answerable questions, own book):**

| Method | First | Top 3 | Top 5 | MRR | Sent to Claude | Places found | Both books: top 3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B. Today's app (words + Haiku terms) | 37 | 50 | 53 | 0.78 | 51 | 56/63 | 47 |
| C. Meaning search only | 40 | 50 | 52 | 0.79 | 51 | 54/63 | 46 |
| **D. B and C combined** | 39 | **52** | **54** | **0.81** | **53** | **58/63** | 47 |

**What the numbers say**
- **Meaning search alone ties today's app, with no Haiku call.** C uses only the student's words, and Voyage reads Telugu, Hinglish and everyday words straight away. Per question it costs one tiny embedding instead of a Haiku call.
- **Combining is best, but only just:** D finds 2 more questions in the top 3 and sends Claude a right page 2 more times. Two of 57 is a small gain; the test set would need to grow to call it certain.
- **Where C beats B:** two-place questions (first place 4 vs 2; "compare mitosis and meiosis" from 6th to 1st), mixed language first places (5 vs 3), and the both-books blood-pressure question (both books' pages in its top 2).
- **Where C loses:** exact textbook terms (12/13 vs 13/13) and short questions. Word search still matters, which is why D keeps both.
- **Still missed by every method:** b17 (photosynthesis vs respiration, a known key gap: pages 227 and 250, found by every method, aren't in the key) and a14 (heart beat when scared, 8th at best).
- **"Not in the book" now has a usable signal.** C's best similarity for the four off-topic questions is 0.31–0.43; real questions sit at 0.47 and up, except two very short ones (a26 "Function of the SA node" 0.25, a01 "What is the dicrotic notch?" 0.27). Short questions score low because there's little meaning to match. A cut-off near 0.45 plus "or a strong word match" would catch all four and spare those two. Step 5 tests that properly.

**Decision for the app:** none yet. D is the leader, but Step 2 (reranking) may change it. Keep the switches; measure again after Step 2.

**CV lines (draft):** Added embedding search (voyage-4, 2,406 pages) and reciprocal rank fusion with BM25; fused retrieval raised top-3 hits from 50 to 52 of 57 and right-page-sent-to-model from 51 to 53, while embedding search alone matched an LLM query rewrite with no LLM call.

## Step 2: reranking, 18 Dec 2026

**What was built:** `VoyageReranker` in `vectors.ts`, and method **E** in the runner: D's top 20 pages go to a reranker, which reads the question and each page together and scores how well the page answers it. Search finds candidates fast; the reranker reads them carefully. Orders are saved in `data/retrieval-set/rerank-v1.json`, keyed by model, scope, question and candidate pages, so reruns are free and any change to D asks again.

**The run:** `rerank-2.5-lite`, 118 searches (each question in its own book and in both books), 1,543,729 tokens: about $0.03 at list price ($0.02 per million).

**Scores (57 answerable questions, own book):**

| Method | First | Top 3 | Top 5 | MRR | Sent to Claude | Places found | Both books: top 3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B. Today's app | 37 | 50 | 53 | 0.78 | 51 | 56/63 | 47 |
| D. Words + meaning, fused | 39 | 52 | 54 | 0.81 | 53 | 58/63 | 47 |
| **E. D, then reranked** | **44** | **53** | **55** | **0.85** | **55** | 58/63 | **50** |

**What the numbers say**
- **The reranker mostly fixes the order:** right page first goes from 39 to 44, and "sent to Claude" from 53 to 55 of 57. Against today's app that's 37 → 44 first and 51 → 55 sent.
- **It helps most where pages share words but not the answer:** "compare mitosis and meiosis" and "roles of mRNA, tRNA and rRNA" move to 1st; the Hinglish DNA-copy question from 9th to 3rd; "heart beats faster when scared", missed by every earlier method, reaches 4th.
- **Searching both books together recovers:** top 3 from 47 to 50, so the reranker stops the other book crowding the right pages out.
- **It can't find what isn't in the 20 candidates.** Places found stay at 58/63: reranking only reorders. b17 is still the known key gap.
- **One loss:** the Hinglish nerve-signal question fell from 5th to 7th.
- **Not a "not in the book" signal on its own:** off-topic questions got best reranker scores of 0.44–0.55, overlapping the lowest real questions (0.5). The meaning-search similarity from Step 1 separated them better.

**Cost per student question if the app used E:** one Haiku call (today), one tiny question embedding and one rerank of 20 pages (about 13,000 tokens, roughly $0.0003). Added wait: one more network call.

**Decision for the app:** E is the clear leader. Next is Step 3 (smarter chunks), measured against E.

**CV lines (draft):** Added a two-stage retrieval pipeline (BM25 + embedding search fused by reciprocal rank fusion, then a cross-encoder reranker); right page first rose from 37 to 44 of 57 and right page sent to the model from 51 to 55, for about $0.0003 a question.

## Step 3: smarter chunks (parent-child), 19 Dec 2026

**What was built:** `pieces.ts` cuts each teaching page into pieces of whole paragraphs up to 600 characters (long paragraphs split at sentence ends with ~100 characters of overlap), never across a page, each carrying its section and subheading in front. 17,086 pieces, median ~430 characters. Search scores pieces; each page ranks by its best piece; Claude still gets whole pages. Methods: **P** word search on pieces, **F** word + meaning on pieces fused, **G** F's top 20 pieces reranked.

**The run:** 17,086 pieces embedded with `voyage-4` (1,738,868 tokens, about $0.10 at list price, inside the free tokens); G reranked 118 searches (284,051 tokens, under 1 cent).

**Scores (57 answerable questions, own book):**

| Method | First | Top 3 | Top 5 | MRR | Sent to Claude | Both books: top 3 |
| --- | --- | --- | --- | --- | --- | --- |
| B. Today's app (pages) | 37 | 50 | 53 | 0.78 | 51 | 47 |
| P. B on pieces | 31 | 44 | 52 | 0.68 | 49 | 41 |
| D. Words + meaning (pages) | 39 | 52 | 54 | 0.81 | 53 | 47 |
| F. D on pieces | 35 | 49 | 53 | 0.74 | 51 | 45 |
| **E. D reranked (pages)** | **44** | **53** | **55** | **0.85** | **55** | **50** |
| G. F reranked (pieces) | 36 | 48 | 54 | 0.75 | 51 | 42 |

**Pieces lost at every stage.** Against E, G was lower on 15 questions and higher on 3, mostly by one or two places.

**Why (two reasons, one about the books and one about my cutter):**
- **OpenStax pages are already short and focused.** A page is about 2,700 characters, usually one section. The "one page, three ideas" problem that pieces solve belongs to dense books like Guyton. Here a whole page gives word search and the reranker more evidence, and a piece gives less. Twenty pieces cover only about 11 pages (6 to 17), so G's reranker also sees fewer pages than E's 20.
- **Two flaws in the cutter, found by reading pieces after the run:**
  - **Table cells became subheadings.** Short capitalised lines without a full stop are table cells as often as headings ("Stimulates androgen production by Glycoprotein"). Tables were chopped into tiny pieces under wrong headings: 705 of anatomy's 7,599 pieces are under 120 characters. The table question a33 fell from 1st to 5th.
  - **Subheadings carried too far, and the left-page header wasn't removed.** "Bisphenol A and Endocrine Disruption" (a boxed feature) stayed the heading for the next page's hypothalamus text, and "17 • The Endocrine System" stayed in the text as a piece of its own.

**Decision:** whole pages stay. E remains the leader. A fixed cutter could narrow the gap, but the first reason is likely to remain for books like these; pieces are worth retrying when a dense book (such as a student's own notes or Guyton) joins the test set.

**Lessons:** smaller isn't automatically better: chunk size should match how the book is written, and a test set shows when it isn't. Read the chunks before embedding them, not after: both cutter flaws were visible in a two-minute sample.

**CV lines (draft):** Tested parent-child chunking (17,086 paragraph pieces with headings) against whole-page retrieval; whole pages won (top-3 53 vs 48 of 57) because the source pages were already short and focused, so chunking was not adopted.

## Step 5: answer check, 19 Dec 2026

**What was built:** `answer-check.ts` with two layers, plus planted mistakes to prove it can fail (8 unit tests).
- **Layer 1, free rules:** every cited page was sent; every number of two or more digits in a cited sentence is on a cited page (digits or words, as books spell out "Ninety-nine percent"); when search found only weak matches (Step 1's signal: meaning similarity under 0.45 and no word score over 15) the answer must say "Not in your material".
- **Layer 2, a Haiku check:** for each cited sentence, do its pages support it? yes, partly or no. Structured outputs at low effort, one retry. **Changed from the plan:** ICMR used temperature 0, but Haiku 5.5 rejects any non-default temperature; structured outputs now keep the reply in shape instead.
- **Planted mistakes (mutation testing):** in each answer, a number changed, a citation moved to another page that was also sent, and an outside sentence added ("controlled mainly by vitamin C…").

**The run:** 20 seeded test questions plus the 4 not-in-the-book ones, answered as the app does today (search B's pages, the book rules, Haiku), then checked. $0.091 in all; answers and checks are saved.

**Planted mistakes caught:**

| Mistake | Planted | Layer 1 | Haiku "no" | Haiku "no" or "partly" |
| --- | --- | --- | --- | --- |
| Wrong number | 8 | **8** | 2 | 8 |
| Citation moved to another sent page | 23 | 1 | 6 | 19 |
| Outside fact | 23 | 0 | **22** | 23 |

**The real answers:**
- **Not in the book:** all 4 were marked weak by search, and all 4 answers said "Not in your material". No answerable question was marked weak.
- **Layer 1:** no issues once numbers in words were read (the one flag, "99 percent", was the page's "Ninety-nine percent").
- **Haiku:** 93 of 124 cited sentences fully supported (75%), 30 "partly", 1 "no". The "partly"s are nearly all wording quibbles ("the page doesn't say *rises*", "the causal wording is stronger than the source"), not errors. The one "no" (b04, crossing over never involves sister chromatids) is a fair catch: the page implies it but doesn't say it.

**What it means**
- **The layers cover each other:** Layer 1 catches wrong numbers for free (8/8, where Haiku said a clear "no" only twice); Haiku catches outside facts (22/23), which Layer 1 can't see.
- **"Partly" is too noisy to show students:** it would put a note on a quarter of all sentences. **"No" is the useful signal:** 1 note in 124 real sentences, against 22/23 planted outside facts.
- **A moved citation is the hardest mistake:** the best rule catches about 7 of 23. Some moves may be harmless (neighbouring pages often both support a sentence), so this number overstates the misses; it needs a closer look before trusting it either way.
- **Faithfulness for today's app on these questions: 75% fully supported, 99% not contradicted.**

**Recommended rule for the app (not built yet):** show "check this in your book" on a sentence when Layer 1 flags it or Haiku says "no". On this run: wrong numbers 8/8, outside facts 22/23, real-answer false alarms 1 in 124.

**Lessons:** test the checker, not just the answers: without planted mistakes, a checker that says "yes" to everything would look the same as a good one. Read the flags: the first Layer 1 flag was the checker's mistake, not Claude's.

**CV lines (draft):** Built a two-layer answer checker for a RAG study app (free citation and number rules, then an LLM support check) and validated it with planted mistakes: it caught 8/8 wrong numbers and 22/23 outside facts with 1 false alarm in 124 real sentences, for about $0.002 per answer.

## Step 5b: the real check in the app, 19 Dec 2026

**What was done:** three real lessons through the app (cardiac cycle, glomerular filtration, synaptic transmission;
Sonnet answering, Haiku checking; about $0.10), timed step by step.

**Timing:** first words 3.3–4.1 s, full answer 11.6–12.9 s, check 4.6–5.6 s after the answer (never blocking it).
Local search is about 10 ms; the time is in the model calls.

**Two problems the test runs never showed:**
1. **A prompt example leaked.** The book rules said "cite its label … like [Heart p. 806]". On the cardiac cycle,
   the very pages that example was taken from, Sonnet cited "[Heart p. 806]" style labels, so Layer 1 flagged 14
   sentences as citing pages the answer wasn't given. The content was right. Fix: the example is built from the
   real first page label. Re-run: 13 citations, all real, 0 marks.
2. **The checker contradicted itself.** A "no" whose reason ended "so this is supported. Verdict corrected". The
   schema asked for the verdict before the reason. Fix (check v2): reason first, then verdict; results are saved
   per check version (`answer-checks-v2.json`).

**Check v2 on the planted mistakes ($0.065):** Haiku "no" on wrong numbers 2 → 5 of 8, moved citations 6 → 9 of 23,
outside facts 22 of 23 (same); real sentences fully supported 93 → 112 of 124; "no" on real sentences 1 → 2 (a13,
b04, both arguably fair).

**Lessons:** run the real thing, not only the test set. Examples in prompts are instructions too: a model will copy
them when they fit. In structured output, field order is thinking order: put the reason before the verdict.

**CV line (draft):** Found and fixed two production issues in a RAG answer checker by running real sessions — a
prompt example copied into citations, and verdict-before-reason ordering in structured output; reordering raised
the checker's detection of planted wrong numbers from 2/8 to 5/8 and cut noisy "partly" verdicts by two thirds (30 to 10).


## Part B: smarter search in the app, 19 Dec 2026

Method E (word search with Haiku's terms + voyage-4 meaning search, merged by rank, then rerank-2.5-lite on the top 20) now runs in the app, behind a setting in My books. **Off by default**, as agreed: E gained 5 questions and lost 2 (a21, a29) on the test set, and the rule was "lose none". The two losses look like gaps in the answer key, but they were found by reading E's results, so the key wasn't changed.

- **Storage:** migration 17 adds `page_vectors` (book, page, model, dims, vector as bytes). The model is part of the key, so a new model adds vectors instead of mixing. PGlite has no vector extension bundled, so similarity is worked out in TypeScript, as in the test runner; a subject's vectors are loaded once and kept in memory.
- **Preparing books:** My books shows each subject's teaching pages, how many are prepared, and the rough tokens and cost before anything is sent. "Prepare" sends only pages without a vector, 48 at a time, saving after each batch. With the setting on, a new book is prepared as soon as it is read.
- **A question never waits long on Voyage:** the question's vector and the rerank share one 3-second limit, with no retries. If the question can't be embedded, or a subject isn't prepared, the app uses word search, and the answer says why under "From your books". If only the rerank fails, the merged order is used (method D).
- **Weak match:** when the best page's meaning similarity is under 0.45 and no word score reaches 15, Claude is told the pages may not cover the question, and the answer check expects "Not in your material".
- **What the student sees:** "Found by smarter search (words and meaning)" under an answer's book pages, or the weak-match note, or why it fell back.
- **Tests (free):** 13 server tests with stand-in embedders (storage, merging, timeouts, fallbacks, the setting, preparing once, a removed book's vectors going with it, the weak-match line), and a browser test of the My books panel. Search *quality* is what the test set measured; these tests check the plumbing.
- **Privacy:** with it on, book pages go to Voyage (MongoDB, US). The panel says so. Before the pilot this goes in the consent page (pilot proposal P6).


## R1: tracing and evals, 19 Dec 2026

**R1a, LangSmith tracing** (commit 2e35e84). One trace per answer, with "find pages", "smarter search", every Claude call (with tokens) and "answer check" nested inside. LangSmith's own wrapper covers streaming and beta calls; plain `messages.parse` (search terms, the answer check) is wrapped by our code. Off unless `.env` turns it on.
- **Lesson:** a 403 from LangSmith with a correct key meant the account lives on another server (AWS, not US). A fake key got the same 403, which is what gave it away. `LANGSMITH_ENDPOINT` fixed it.

**R1c, eval suites with promptfoo.** `pnpm eval search | answer-check | all`. promptfoo runs custom TypeScript providers that call study tree's own code (word search, `smartRank`, `layer1`, the Haiku check), with free JavaScript graders. Everything is read from saved results first, so a rerun is free; `--yes` buys only what's missing. Each complete run is compared with the last: every score, and every case that flipped. promptfoo's telemetry, update check and sharing are off.
- **First run reproduced the log exactly**, which is the check that the suites measure the same thing: word search first 37, top 3 50, sent 51 of 57; answer check v2: Haiku "no" on 5/8 wrong numbers, 9/23 moved citations, 22/23 outside facts; 22 of 24 real answers with no false alarm.
- **Smarter search in the suite** uses the app's own `smartRank`, not the runner's copy. Its 61 reranks were never saved in this form, so its first run costs about $0.02 (Voyage).
- **Lesson:** an eval is only trusted once it reproduces numbers you already know. Graders have their own unit tests, so a grading mistake can't quietly move the scores.

**R1b + R1c, the first real traces (19 Dec).** Six real follow-ups with smarter search on: the search took about 0.5 s each (1.7 s the first time, loading 1,081 page vectors), well inside its 1 s target. But Haiku's textbook-terms call before every search took 1.4 to 3.4 s, the biggest wait before the first words. The search suite then scored smarter search without the terms: first 44, top 3 53, sent 54 of 57 (with terms: 44, 53, 55). **Decision (founder, 19 Dec): with smarter search on, no terms call.** Word search keeps them, and a fallback to words asks for them then.
- **Lesson:** traces showed where the time went; the eval showed what removing it would cost. Neither alone would have been enough.
- **Also found by the eval:** the 4,000-character page cut hid the end of 13% of pages from Claude and the reranker (the dicrotic notch at character 4,168). Raised to 6,000: smarter search in the app now matches the bench (44, 53, 55).

## R2: Check my answer (19 Dec 2026)

A student's exam answer is split into claims, each claim is found in their books and marked supported / not in your
book / contradicts, and the answer's shape gets short feedback. Built as a LangGraph.js graph (1.8.1):
split → find (one task per claim, in parallel, with `Send`) and shape feedback at the same time → check → combine.
Proposal: C:\dev\proposals\2026-12-19-study-tree-r2-check-my-answer.md.

**Eval 1, planted mistakes** (6 anatomy topics; Sonnet wrote a correct answer per topic and five copies with one
planted mistake each; `pnpm eval check-my-answer`):

| | target | v1 | v2 |
|---|---|---|---|
| planted mistakes caught | ≥ 80% | 28/30 | **30/30** |
| right colour (red for wrong, grey for outside) | | 28/30 | **30/30** |
| correct claims marked red | ≤ 1 in 20 | 0/73 | **1/79** |

- **v1's two misses were the split's fault, not the check's.** Restating "remodeling leads to injury, exercise…" in
  plain words, Haiku wrote "is triggered by", which is the book's version, so the check passed a claim the student
  never made. v2 tells the split never to correct the student, and shows the check the student's own words.
- **v2's one red on a correct answer** is a fine point: the answer said potassium channels open "then" (after the
  sodium gate closes); the page says "just as". The checker quoted the page. Fair, if strict.
- **Cost** about $0.003 a check. **Time** about 16 s (median): slower than the 5–10 s the proposal guessed; most of it
  is the check step reading up to 12 pages and reasoning about each claim.
- **LangGraph lessons:** a node can't share a name with a state field ("shape" had to become "give shape");
  parallel tasks need a reducer on the state they write (`found` concatenates); a join waits with
  `addEdge(["check", "give shape"], "combine")`.
- Eval spend: $0.24 (v1, incl. Sonnet writing the answers once) + $0.11 (v2).

**R2 speed (v3, v4).** LangSmith traces of the eval's checks showed where the time went: split about 4 s, shape
feedback 1.5 s (alongside), finding pages almost nothing, and **one check call for all claims 8–12 s**: Haiku writes
a reason, a verdict and the book's words for every claim in turn. v3 checks claims in groups of 3, all at once,
and the screen counts up as each group finishes. v4 adds one line to the check prompt: check the direction of a
cause or a change.

| | v2 | v3 (groups of 3) | v4 (+ direction line) |
|---|---|---|---|
| median time | 16.0 s | 8.5 s | **8.2 s** |
| slowest | 21.9 s | 12.9 s | **11.5 s** |
| cost a check | $0.0031 | $0.0046 | $0.0047 |
| planted mistakes caught | 30/30 | 29/30 | **29/30** |
| correct claims marked red | 1/79 | 1/76 | **0/74** |

- **Kept: v4.** Twice as fast, both targets met with room, no false alarms.
- **Known weakness:** a fully reversed cause that uses the page's own words ("remodeling leads to injury, exercise"
  when the page says injury and exercise lead to remodeling). v4's reason even quoted the page correctly and then
  said "the claim is stated as the pages say it". v2 caught it once; v3 and v4 missed it. One case, so it can be
  run-to-run variation; stopped tuning here rather than chase it with more prompt changes.
- **Lesson:** the trace said which step to fix, and the eval said what the fix cost in quality. Parallel calls
  trade a little money (pages sent to more than one call) for half the wait.
- Eval spend for speed: $0.17 (v3) + $0.17 (v4). R2 so far: about $0.86.

## R3: LangChain.js retrievers against ours (19 Dec)

Proposal: C:\dev\proposals\2026-12-19-study-tree-r3-langchain-retrievers.md. LangChain.js (`@langchain/classic`
1.0.67, `@langchain/community` 1.1.29, `@langchain/anthropic` 1.6.10) as development packages only, on the same 57
questions, the same books and the same saved voyage-4 vectors as ours. Three adapters: our saved vectors in a
`MemoryVectorStore`, our embedder as `Embeddings`, our Voyage reranker as a document compressor (LangChain.js has no
Voyage reranker). Suite: `pnpm eval langchain`.

| | Method | Right page first | Sent | Search time (median) |
|---|---|---|---|---|
| **E** | **ours (in the app)** | **44** | **54** | under 1 s live* |
| L1 | `BM25Retriever` | 16 | 28 | 70 ms |
| L2 | `EnsembleRetriever` (BM25 + our vectors, RRF k=60) | 23 | 46 | 78 ms |
| L3 | L2 + Voyage rerank | 43 of 54 | 50 of 54 | * |
| L4 | `MultiQueryRetriever` (Haiku: 3 versions) | 41 | 49 | 1.0 s |
| L4r | L4 + Voyage rerank | 44 | 55 | 1.3 s |
| L5 | `HydeRetriever` (Haiku: a made-up textbook passage) | 40 | 55 | 1.8 s |
| L5r | L5 + Voyage rerank | 44 | 55 | 2.3 s |

\* E's and L3's times in the eval are from saved vectors and reranks, so they leave out the network; E measured
live in the app is well under 1 s. L4/L5 times include a live Haiku call.

**Decision: keep ours.** No LangChain method beats E on right page first, and the two that send one more page
(L4r, L5r: question a14) are over the 1-second limit because of the Haiku call before searching, the same kind of
wait we removed when smarter search dropped Haiku's terms.

**What I learned:**
- **Once reranked, every pipeline chose the same first page as ours on every question.** The reranker decides;
  what feeds it matters only if the right page is in the pool. So the work worth doing is in the reranker and in
  getting the right page into the top 20, not in clever fusion.
- **The name hides the defaults.** LangChain's BM25 lowercases and splits on spaces only: "heart?" never matches
  "heart", common words count as much as terms, nothing is weighted, and every page is scored from scratch on
  every question. Ours cleans punctuation, drops common words and weights headings: 28 vs 54 sent.
- **Two silent traps, found only because the eval looked odd:**
  - `HydeRetriever` with no prompt sends the bare question, so the model answers it instead of writing a page. The
    method only works with a passage prompt.
  - `ChatAnthropic` sends no thinking setting unless one is given; Haiku 5.5 then thinks by default, and on long
    questions the thinking used all 800 tokens, so 36 of 57 replies were empty. Fixed with thinking off.
- **What the framework saved:** fusion, multi-query and HyDE were each a few lines once the adapters existed, and
  the model cache gave free reruns. **What it cost:** a large dependency tree (the community package brings
  packages we don't use), three adapters, and reading the library's code to find out what it really does.
- Spend: $0.087 + $0.055 = **$0.14** (approved budget $0.10, raised to about $0.13 for the rerun; the estimate
  missed MultiQuery's extra question vectors). Three L3 questions are not scored: pages with no text reached the
  reranker; fixed in the compressor, not rerun.

## R4: agentic RAG — each book as a tool (19 Dec)

Proposal: C:\dev\proposals\2026-12-19-study-tree-r4-agentic-rag.md. Two books (OpenStax Anatomy and Physiology 2e,
Biology 2e), the same 57 questions, the same search (E) underneath every way, Haiku 5.5 with thinking off.
`langchain` 1.6.13 (`createAgent`), development only. Suite: `pnpm eval agentic`.

| | Way | Right page first | Sent | Every part (6 compare questions) | Pages sent | Time (median) | Haiku a question |
|---|---|---|---|---|---|---|---|
| ceiling | E on the right book (perfect routing) | 44 | 54 | 2 | 4 | – | – |
| **today** | E over both books at once | **33** | 52 | 2 | 4 | 0.2 s | – |
| **F** | Haiku picks the book, then E | **43** | 53 | 2 | 4 | 1.0 s | $0.00015 |
| **A** | `createAgent`, a search tool per book | 41 | **56** | **4** | 5 | 2.4 s | $0.0004 |

Times include the live Voyage calls; "today" leaves out Haiku entirely.

**What it showed:**
- **Searching every book at once costs the first page.** Over both books, the right page comes first for 33
  questions instead of 44: pages from the other book crowd in. A student with several books in a subject gets a
  worse first page today, and it would get worse with more books.
- **The filter wins back almost all of it** (43 of 44) for one small Haiku call, about 0.8 s and a hundredth of a
  cent. It meets the win rule: more pages sent and first right, extra wait under about a second.
- **The agent is the only way that splits.** On every compare question it searched each part on its own
  ("mitosis", then "meiosis") and found a right page for every part on 4 of 6, where one search finds both on
  only 2. It sends the right page for 56 of 57, the best of all. But it takes 2.4 s before the answer can start,
  over the limit, and its first page is slightly worse than the filter's.
- **"Wrong book" is often not wrong.** Of the 3 questions the filter routed away from the test set's book,
  "Why do I shiver when I'm cold?" and "How does the body regulate blood pressure?" went to the anatomy book,
  which covers both; the test set had named the biology pages. Routing was effectively right on every question.
- **Not in either book:** all three ways declined all 4 (the filter picked no book; the agent searched nothing).
- **The framework:** `createAgent` with two `tool()`s was short to write, and LangChain's `FakeToolCallingModel`
  let the wiring be tested with no network before anything was bought. The same thinking trap as R3 applied
  (thinking off on purpose).

**Decision (bench):** **F wins** for subjects with more than one book; **A** is the best finder but too slow for
every question. A middle way fits both results: the filter for every question, and splitting only when the
question asks to compare or link. Moving either into the app needs its own proposal; nothing in the app changed.
With one book per subject (the pilot's case) routing does nothing, so this matters when students add books.

Spend: **$0.07** (budget $0.15).

## R6: exam coach, MCP, Google (20 Dec)

Proposal: C:\dev\proposals\2026-12-20-study-tree-r6-exam-coach.md (Q1–Q6 answered as recommended). "Plan my study"
is a small agent (`createAgent`, Haiku 5.5, thinking off) with three tools: `read_progress`, `make_plan`,
`save_plan`. The dates and rules are worked out in plain code (`study-plan.ts`). The model only chooses the order and
writes the words. It pauses before `save_plan` (`humanInTheLoopMiddleware`), and the student approves or asks for a
change. It is behind a setting, off by default.

**Plan eval** (10 student situations: exam in 7 days, 3 weak topics, missed days, 40 topics in 20 days, weekends
only…; graded in code for pause, rules, request kept, honest words, cost):

| Coach | Situations passed | Cost a plan | Time |
|---|---|---|---|
| Haiku 5.5, prompt v1 | 8 / 10 | $0.0013 | 6 s |
| Sonnet 5.5, prompt v1 | 9 / 10 | $0.025 | 10.5 s |
| **Haiku 5.5, prompt v2** | **10 / 10** | **$0.0012** | 6 s |

**Tool loadout** (step 8; 30 tools: study tree's 6 MCP tools, the coach's 3, Google Calendar's 9 and Drive's 12, as
Google's servers list them; 25 requests; are the needed tools among the 4 chosen?):

| Choose the 4 by | Needed tools among the 4 (target 23) |
|---|---|
| words (BM25) | 14 / 25 |
| meaning, Voyage, whole description | 16 / 25 |
| **meaning, Voyage, first 300 characters** | **18 / 25** |

All 30 tool definitions cost **22,702 input tokens on every model call**; the 4 chosen, about 2,200.

**What it showed:**
- **Code for the sums, the model for the words.** Dates, spaced revision and minutes a day are exact in code and
  checked by a grader (`checkPlan`). Haiku only orders the topics and explains. That is why the cheapest model
  passes every situation: the hard part is not left to it.
- **The prompt fixed more than the bigger model did.** Sonnet's lead over Haiku (9 against 8) came from two failures
  that were really the prompt's fault. One situation asked for two things that cannot both be met. After the prompt
  was fixed (v2), Haiku passed 10 of 10 at a twentieth of Sonnet's price.
- **An approval pause needs its own guard.** Once, Haiku asked to save a plan it had never made. Now, a pause
  with no plan made is sent back with "call make_plan first", up to twice. The pause makes a model's mistake
  visible; it does not stop the mistake being made.
- **The limit is a message too.** When the 8-call limit stopped a run, LangChain added its own "Model call limits
  exceeded" text. That would have reached the student, and it was counted as a model call. Both are now handled.
- **Using MCP from both ends.** As a server (step 6), study tree offers 6 read-only tools to the Claude desktop
  app over stdio. As a client (step 7), it calls Google's own Calendar and Drive MCP servers. Both were tested with
  the official SDK's in-memory transport, against a fake Google that has Google's real tool names and fields.
- **Writes to Google are code, not the model.** The student's click is the approval, and the button first says
  exactly what will be added. No model decides to write to someone's calendar.
- **Tool definitions are the hidden cost of MCP.** Google's tools are long. `create_event` alone is 4,136 tokens,
  more than a page of a book. Connecting whole MCP servers to an agent multiplies the cost of every call.
- **A loadout finds the main tool but not the unspoken first step.** "Move my session to Friday" finds
  `update_event`, but not `search_events`, which must find the event first. 6 of the 7 misses with Voyage are this
  kind. Cutting long descriptions to their first 300 characters helped (16 → 18). Most of their length is about
  how to fill in fields, not what the tool is for.

**Decisions:**
- **The coach is in the app, on Haiku**, behind its setting.
- **The loadout is not in the app.** It is below its target, and no agent in study tree holds more than 3 tools
  today. To try next, on a new set of requests (these 25 were written by the same person as the answers): add, with
  each chosen tool, the tool that finds its target.
- **Still to do:** the real Google run on the founder's account (waits on the Google Cloud setup, docs/google.md),
  and trying the MCP server from the Claude desktop app (docs/mcp.md). R6's "done when" needs both.

**Open:** what to do with the spare time on light days near the exam, after every topic is learned.

Spend: **$0.29** (budget about $0.55): plan eval $0.29 with Sonnet; the real try $0.0012; loadout $0.0003.

**CV lines:**
- Built an exam-planning agent (LangChain.js `createAgent`, Claude Haiku) with human approval before any write;
  deterministic scheduling in code, graded by an automatic checker on 10 scenarios (10/10, $0.0012 a plan, a
  twentieth of the larger model's cost).
- Exposed the app as an MCP server to the Claude desktop app, and consumed Google's official Calendar and Drive MCP
  servers as an MCP client with OAuth; tested against an in-memory fake server.
- Measured tool loadout (embedding-based tool selection) on 30 real MCP tools: 90% fewer tool-definition tokens, the
  right tools chosen in 18 of 25 requests; kept out of production until it meets its target.
