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
/** Each page's text is cut to this many characters (a dense textbook page is about 3,000 to 4,000). */
export const PAGE_CHARS = 4000;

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
  "After each fact or explanation taken from a page, cite its label in square brackets, exactly as given, like [Heart p. 806].",
  "Only cite labels from the list below. Page numbers you see inside the page text, figure numbers or numbers in pictures are not page labels.",
  "If the learner needs something these pages do not cover, you may add it, but mark that part clearly with the words \"Not in your material\".",
  "If the pages do not cover the question at all, say so first, then answer briefly and mark the answer \"Not in your material\".",
  "Answer in the language the learner writes in; keep the book's technical terms in English.",
].join(" ");

/** The system prompt with the book rules and the pages added after it. */
export function withBook(system: string, input: { subject: string; topic?: string | null; pages: BookPage[] }): string {
  const about = input.topic ? `Subject: ${input.subject}. Syllabus topic: ${input.topic}.` : `Subject: ${input.subject}.`;
  const pages = input.pages.length
    ? input.pages.map((p) => `[${p.label}]\n${p.text.slice(0, PAGE_CHARS).trim()}`).join("\n\n---\n\n")
    : "(No pages from the learner's books were found for this. Say so, and mark anything you add \"Not in your material\".)";
  return `${system}\n\n${BOOK_RULES}\n${about}\n\nPages from the learner's books:\n\n${pages}`;
}

/** The first question in a "Teach me this topic" chat. */
export const teachQuestion = (title: string) => `Teach me: ${title}`;
