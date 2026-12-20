import type { BookPageRef } from "@study-tree/contracts";

/**
 * Phase 1a slice 4 (16 Dec): teaching from the student's own books.
 *
 * The pages go in the system prompt, each with a short label ("Heart p. 806"). Claude teaches from them, cites the
 * label after each fact, and marks anything it adds from outside them as "Not in your material". The rules come from
 * the 16 Dec tests in C:\dev\research\medicine-test (page references, outside knowledge, the student's language,
 * printed page numbers rather than numbers read off pictures). They are written for any subject.
 */

/** "Teach me this topic": at most this many of the topic's linked pages, best first. */
export const TOPIC_PAGES = 6;
/** A follow-up question: at most this many of the best pages from search. */
export const SEARCH_PAGES = 4;
/** A search hit counts when it scores at least this share of the best hit; weak matches only add noise. */
export const SEARCH_SHARE = 0.35;
/**
 * Each page's text is cut to this many characters. 19 Dec (R1c): was 4000, which cut the end off 13% of textbook pages
 * (about 500 characters each, sometimes the part that answers: "dicrotic notch" sits at character 4,168 of its page).
 * 6000 sends every page of the test books whole (the longest has 5,713); an answer grows by about 70 tokens on average.
 */
export const PAGE_CHARS = 6000;

export interface BookPage extends BookPageRef {
  text: string;
}

/** The short label a page is cited by: the book's name (shortened) and its printed page, or PDF page if unknown. */
export function pageLabel(bookName: string, pdfPage: number, printedPage: number | null): string {
  const name = bookName.length > 28 ? `${bookName.slice(0, 26).trimEnd()}…` : bookName;
  return printedPage === null ? `${name} PDF p. ${pdfPage}` : `${name} p. ${printedPage}`;
}

export const BOOK_RULES = [
  "The learner is studying from their own books. Pages from them are given below, each starting with its label in square brackets.",
  "Teach from these pages. Use the book's words for technical terms, so the learner recognises them in the book and in the exam.",
  // A fixed example label got copied (real check, 19 Dec): on the cardiac cycle, the pages the example came from,
  // Sonnet cited "[Heart p. 806]" instead of the real labels. withBook adds an example from the real first label.
  "After each fact or explanation taken from a page, cite its label in square brackets, exactly as it appears in the list below.",
  "Put one label in each pair of brackets; for two pages write [A p. 1] [A p. 2].",
  "Only cite labels from the list below. Page numbers you see inside the page text, figure numbers or numbers in pictures are not page labels.",
  // Found in the real check (16 Dec): each answer is sent only its own pages, so Claude "corrected" an earlier, right citation.
  "Earlier answers in this chat may cite pages that are not in the list below: they came from other pages of the same books and are right. Do not correct or question them.",
  "If the learner needs something these pages do not cover, you may add it, but mark that part clearly with the words \"Not in your material\".",
  "If the pages do not cover the question at all, say so first, then answer briefly and mark the answer \"Not in your material\".",
  "Answer in the language the learner writes in; keep the book's technical terms in English.",
].join(" ");

/** The system prompt with the book rules and the pages added after it. */
/** Part B: said to Claude when smarter search found only weak matches (the books may not cover the question). */
export const WEAK_MATCH_NOTE =
  "Search found only weak matches for this question: these pages may not cover it. If they don't, say so first and mark your answer \"Not in your material\".";

export function withBook(system: string, input: { subject: string; topic?: string | null; pages: BookPage[]; weak?: boolean }): string {
  const about = input.topic ? `Subject: ${input.subject}. Syllabus topic: ${input.topic}.` : `Subject: ${input.subject}.`;
  const pages = input.pages.length
    ? input.pages.map((p) => `[${p.label}]\n${p.text.slice(0, PAGE_CHARS).trim()}`).join("\n\n---\n\n")
    : "(No pages from the learner's books were found for this. Say so, and mark anything you add \"Not in your material\".)";
  const example = input.pages[0] ? ` For example: [${input.pages[0].label}].` : "";
  const weak = input.weak && input.pages.length ? `\n${WEAK_MATCH_NOTE}` : "";
  return `${system}\n\n${BOOK_RULES}${example}\n${about}${weak}\n\nPages from the learner's books:\n\n${pages}`;
}

/** The first question in a "Teach me this topic" chat. */
export const teachQuestion = (title: string) => `Teach me: ${title}`;

// ---------- Phase 1a slice 5 (16 Dec): exam practice ----------

export interface ExamShape {
  kind: "university" | "competitive";
  name: string | null;
  numericals: boolean;
}

/** Exam practice rules, shaped by the subject's exam. Always answered by the main model (Sonnet). */
export function examRules(exam: ExamShape): string {
  const named = exam.name ? ` (${exam.name})` : "";
  const rules = exam.kind === "university"
    ? [
        `This is exam practice for a university written exam${named}.`,
        "Write a model 10-mark answer and then a model 5-mark answer on this topic, under the headings \"10-mark answer\" and \"5-mark answer\".",
        "Write them as an examiner expects: a one-line definition or introduction, headings and numbered points, and the labelled diagram the learner should draw (as a picture or mermaid block, with its labels listed).",
        "After each answer, list in a few words the points that earn the marks.",
        "End with three likely exam questions on this topic, as a numbered list.",
      ]
    : [
        `This is exam practice for a competitive multiple-choice exam${named}.`,
        "Write 5 multiple-choice questions from these pages, from easy to hard, each as a check block.",
        "In each Why line, give the reason in one sentence and cite the page label it comes from.",
        "Make the wrong options ones a learner might really pick, not silly ones.",
        "The limit of three blocks an answer does not apply to exam practice.",
      ];
  if (exam.numericals) {
    rules.push(
      "Then, under the heading \"Worked problems\", work 2 numerical problems from these pages step by step: the given values with units, the formula, each step, and the answer with its unit.",
      "Then give one problem for the learner to try, as a check block whose options are numbers with units.",
    );
  }
  rules.push("Use only these pages; mark anything else \"Not in your material\".");
  return rules.join(" ");
}

/** The question sent for exam practice. */
export const examQuestion = (title: string) => `Exam practice: ${title}`;
