# RAG learning log (study tree)

*One entry per step: what was tried, the scores before and after, what surprised us, what we'd do differently, and CV lines. Study tree is being used to learn retrieval-augmented generation step by step: each new method is built behind a switch, measured on a labelled test set, and kept only if it wins.*

**Where things are**
- Test set (questions and right pages): `apps/api/src/retrieval/set-v1.json`
- Scripts: `apps/api/src/retrieval/` (run from `apps/api` with `npx tsx src/retrieval/<script>.ts`)
- Books, page texts and the check sheet: `data/retrieval-set/` (git-ignored: the PDFs are large and the page texts are the books' own words)

**The steps:** 0 test set · 1 meaning search (embeddings) · 2 reranking · 3 smarter chunks · 4 built-in citations · 5 answer check · 6 across languages · 7 agentic search.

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

**Next:** the founder checks 15 random questions (`data/retrieval-set/v1-check-sheet.md`). Then the runner scores method A (plain word search) and B (today's app search).

**Scores:** none yet.

**CV lines (draft):** Built a 61-question labelled retrieval test set over 2,822 textbook pages in two subjects, covering 8 question kinds including Telugu and Hinglish, with automated key validation.
