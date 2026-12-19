# Week 2 demo video — script (5 minutes or less)

*Draft, 19 Dec 2026. Record with the app running on real Claude (`pnpm dev`). Speak plainly; the times are a guide.*

**Before recording**
- Open study tree with a subject that has both books added and a syllabus linked (Anatomy and Physiology).
- Have ready: a topic to teach (e.g. "Stroke volume"), a follow-up question in everyday words, one in Telugu or
  Hinglish, and an off-topic one ("What is the paracetamol dose for a child?").
- Open `docs/rag-learning-log.md` in a second tab, on the Step 2 table and the Step 5 table.
- Close other tabs and notifications.

---

## 0:00–0:30 — What it is

**Show:** the app's main page, then My books (two books, syllabus topics linked to pages).

**Say:** "This is study tree, a study app where every answer comes from the student's own textbooks. Here I've
added two OpenStax books — about 2,800 pages — and a syllabus. Each topic is linked to the pages that teach it.
This week I turned it into a measured RAG system: every retrieval method is scored on a labelled test set and
kept only if it wins."

## 0:30–1:30 — A lesson from the book, with citations

**Show:** click "Teach me Stroke volume". Let it stream. Hover a citation; open it to show the PDF page.

**Say:** "Teach me this topic sends the topic's pages to Claude Sonnet with rules: teach from these pages, cite
each fact's page, and say 'Not in your material' for anything the pages don't cover. Every citation opens the
real page. A few seconds after the answer, an answer check runs: each cited sentence is checked against its
page, and anything the page doesn't support gets a small 'Check this in your book' mark." (Point to a mark if one
appears; if none: "No marks here — the page supports every sentence.")

## 1:30–2:30 — Hard questions: everyday words, Telugu, and "not in the book"

**Show:** ask the everyday-words follow-up; then the Telugu/Hinglish one; point at the cited pages. Then ask the
off-topic question.

**Say:** "Students don't ask in textbook words. Plain word search found the right page in the top 3 for only 6 of
14 everyday-word questions; an LLM rewrite into textbook terms took that to 13. Embeddings read Telugu and
Hinglish directly. And when the books don't cover a question" (off-topic answer appears) "it says so: 'Not in
your material'. All four off-topic test questions were handled this way, with no false alarms."

## 2:30–3:45 — How I measured it

**Show:** the learning log, Step 2 table, then Step 3 and Step 5 tables.

**Say:** "Here's the test set: 61 questions in 8 kinds, with right pages labelled from the books' sections, not
from search results. Plain word search: 34 of 57 in the top 3. Adding the LLM rewrite: 50. Embeddings fused with
word search by reciprocal rank fusion: 52. Then a reranker: 53 in the top 3, right page first from 39 to 44, and
the right page sent to the model 55 times out of 57.
I also tried smaller chunks — paragraph pieces — and they lost at every stage, because these textbook pages are
already short and focused. So whole pages stay.
And I tested the checker itself, by planting mistakes: it caught 8 of 8 wrong numbers and 22 of 23 made-up facts,
with one false alarm in 124 real sentences."

## 3:45–4:30 — How I used AI coding tools

**Show:** a proposal file in `C:\dev\proposals` and a terminal running a test or the runner.

**Say:** "I built this with Claude Code. The workflow: it writes a proposal first, I approve it, then it builds
behind a switch, writes the tests — unit, API and browser tests — and runs the evaluations. Every paid run needed
my yes first; the whole week's model and embedding spend was well under a dollar."

## 4:30–5:00 — What's next

**Say:** "Next: the reranked search goes into the app behind a setting; then tracing and evals with LangSmith;
LangGraph for a 'check my answer' feature; and the course's agentic RAG, with each subject as a tool. Thanks for
watching."

---

**After recording:** check it's under 5 minutes; upload; put the link in the Google Doc and the form.
