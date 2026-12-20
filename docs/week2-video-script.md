# Week 2 demo video — script (5 minutes or less)

*Draft, updated 19 Dec 2026 (late). Record with the app running on real Claude (`pnpm dev`). Speak plainly; the times are a guide.*

**Before recording**
- Open study tree on My books, with the Anotomy subject (smarter search **on**, its pages prepared) and
  **Check my answer: On**.
- Have ready: a topic chat that is already taught (e.g. "Action potential"), a follow-up in everyday words
  ("Why does my heart beat faster when I'm scared?"), one in Telugu ("గుండె ఎలా కొట్టుకుంటుంది?"), an off-topic
  one ("How many players are in a cricket team?"), and a short exam answer to paste, with one deliberate mistake
  (below).
- Second tab: LangSmith, project "study-tree", on a recent "answer" trace.
- Third tab: a terminal in `apps/api`, with `pnpm eval check-my-answer` ready (it is free: results are saved).
- Fourth tab: `docs/rag-learning-log.md`, on the Step 2 table.
- Close other tabs and notifications.

**The answer to paste** (the third sentence is wrong: the book says osteoclasts break bone down):
> Bone remodeling replaces old bone with new bone throughout life. It is carried out by osteoblasts and
> osteoclasts. Osteoblasts break down old bone and release calcium into the blood. Parathyroid hormone raises
> blood calcium when it is low.

---

## 0:00–0:30 — What it is

**Show:** My books: the book, the syllabus topics linked to pages, the Smarter search and Check my answer panels.

**Say:** "This is study tree, a study app where every answer comes from the student's own textbooks. I add the
books and the syllabus, and each topic is linked to the pages that teach it. This week I turned it into a measured
RAG system: every retrieval method is scored on a labelled test set, and kept only if it wins."

## 0:30–1:30 — Questions students really ask

**Show:** in the topic chat, ask the everyday-words follow-up; point at "From your books" and "Found by smarter
search". Then the Telugu question. Then the cricket question.

**Say:** "Students don't ask in textbook words. Smarter search combines word search with meaning search — voyage-4
embeddings — fuses them with reciprocal rank fusion, and reranks the top 20. It finds the right page for 54 of 57
test questions, and it reads Telugu directly. Every citation opens the real page. And when the books don't cover
a question" (cricket answer) "it says 'Not in your material' instead of making something up."

## 1:30–2:30 — Check my answer (LangGraph)

**Show:** click "Write an answer", paste the answer, click "Check my answer". Let the steps show. Open the red
point: the reason, the book's own words, the page link. Point at the shape feedback.

**Say:** "New this week: a student writes an exam answer and each point is checked against their book. It's a
LangGraph graph: split the answer into claims, find each claim's pages in parallel, check each one, and give
feedback on the answer's shape. Here it caught my mistake: I wrote that osteoblasts break down bone, and the book
says osteoclasts do — with the page. It's not a mark; it's evidence."

## 2:30–3:30 — Tracing and evals

**Show:** the LangSmith trace: "find pages", "smarter search", the Claude call with tokens, "answer check". Then
the terminal: run `pnpm eval check-my-answer`; show the table and "Spent this run: $0.0000".

**Say:** "Every answer is traced in LangSmith. The traces showed my biggest wait: an extra Haiku call to rewrite
the question, 1.4 to 3.4 seconds before every answer. The eval showed it only gained one test question with
hybrid search, so I dropped it — follow-ups now start in 1.3 to 3 seconds.
The evals run with one command, from saved results, so a rerun is free. For Check my answer, I planted mistakes in
correct answers — wrong numbers, swapped causes, wrong terms, outside facts. The first version missed two swapped
causes: the split step was quietly correcting the student. After the fix, and after the traces showed one slow
check call — now split into small groups that run at the same time — it catches 29 of 30, with no false alarms,
in about 8 seconds instead of 16."

## 3:30–4:15 — What the numbers say

**Show:** the learning log, Step 2 table.

**Say:** "The test set: 61 questions, right pages labelled from the books' sections, not from search results.
Plain word search found the right page first for 19 of 57. Adding the query rewrite: 37. Embeddings fused, then a
reranker: 44. I also tried smaller chunks, and they lost at every stage, because these textbook pages are already
short and focused — so whole pages stay."

## 4:15–4:45 — How I used AI coding tools

**Show:** a proposal file in `C:\dev\proposals`.

**Say:** "I built this with Claude Code. It writes a proposal first, I approve it, then it builds behind a
switch, writes the tests — unit, API and browser tests — and runs the evals. Every paid run needed my yes first;
everything over the two weeks cost about a dollar."

## 4:45–5:00 — What's next

**Say:** "Next: LangChain.js retrievers against mine on the same test set, then agentic RAG with each subject as a
tool, and then a pilot with real physiology students. Thanks for watching."

---

**After recording:** check it's under 5 minutes; upload; put the link in the Google Doc and the form.
