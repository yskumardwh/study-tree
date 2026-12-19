import { expect, test } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * Answer check (19 Dec): lessons, exam practice and Explain better are checked against their pages after they finish.
 * The fake provider's check says "no" to a sentence containing "[check-no]", and "yes" to everything else. Nothing is
 * billed.
 */
test("a sentence its page doesn't support gets 'Check this in your book'; supported answers get no mark", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Checked physiology");
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Checked physiology", exact: true });
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]) });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });
  await subject.getByRole("button", { name: "+ Add the syllabus" }).click();
  await page.getByLabel("Syllabus text").fill("Unit 1 The heart\nStroke volume");
  await page.getByRole("button", { name: "Make topics" }).click();
  await subject.getByRole("button", { name: "Link topics to pages" }).click();
  await subject.getByRole("button", { name: "Link topics", exact: true }).click();
  await expect(subject.getByRole("listitem", { name: "Stroke volume" }).getByRole("link")).toHaveCount(3);

  // The lesson is checked and its page supports it: no mark.
  await subject.getByRole("button", { name: "Teach me Stroke volume" }).click();
  const main = page.getByRole("main");
  const lesson = main.getByRole("article", { name: "Answer" }).last();
  await expect(lesson).toContainText("From your books: [Heart PDF p. 4]");
  await expect(lesson.getByRole("button", { name: "Check this in your book" })).toHaveCount(0);

  // A follow-up (Haiku) isn't checked; Explain better (Sonnet) is, and the fake check doubts this sentence.
  await main.getByRole("textbox", { name: "Your message" }).fill("Tell me [check-no] please about stroke volume");
  await main.getByRole("button", { name: "Send", exact: true }).click();
  const quick = main.getByRole("article", { name: "Answer" }).last();
  await expect(quick.getByText("the best pages for this question, answered by Claude Haiku")).toBeVisible();
  await expect(quick.getByRole("button", { name: "Check this in your book" })).toHaveCount(0);
  await quick.getByRole("button", { name: "Explain better" }).click();
  const better = main.getByRole("article", { name: "Answer" }).last();
  await expect(better.getByText("Version 2 of 2")).toBeVisible();
  const mark = better.getByRole("button", { name: "Check this in your book" });
  await expect(mark).toBeVisible();

  // Tapping it shows why; the mark is the app's own control, not part of the answer's text.
  await mark.click();
  await expect(better.getByRole("note").filter({ hasText: "The cited page doesn't say this." })).toBeVisible();
  await page.screenshot({ path: "test-results/answer-check.png", fullPage: true });

  // It's saved: after a reload the mark is still there.
  await page.reload();
  await expect(main.getByRole("article", { name: "Answer" }).last().getByRole("button", { name: "Check this in your book" })).toBeVisible();
});
