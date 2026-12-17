import { expect, test, type Locator, type Page } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * Phase 1a slice 5 (16 Dec): exam practice in the shape of the subject's exam, and a topic's progress.
 * The fake provider's competitive-exam practice has two Check yourself questions: answers B and C.
 */

/** Picks an option in a Check yourself card and waits until the topic has counted it. */
async function pick(page: Page, card: Locator, letter: string) {
  const counted = page.waitForResponse((r) => r.url().includes("/check") && r.request().method() === "POST");
  await card.getByRole("button", { name: new RegExp(`^${letter}`) }).click();
  await counted;
}

test("exam practice from a topic's pages; right answers move the topic to checked", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  const form = page.getByRole("form", { name: "Add a subject" });
  await form.getByRole("textbox", { name: "Subject", exact: true }).fill("Exam physiology");
  await form.getByLabel("Competitive exam (multiple choice)").check();
  await form.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Exam physiology", exact: true });
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]) });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });
  await subject.getByRole("button", { name: "+ Add the syllabus" }).click();
  await page.getByLabel("Syllabus text").fill("Stroke volume\nGlomerular filtration");
  await page.getByRole("button", { name: "Make topics" }).click();
  await subject.getByRole("button", { name: "Link topics to pages" }).click();
  await subject.getByRole("button", { name: "Link topics", exact: true }).click();
  await expect(subject.getByText("Still to do before the exam: teach 2, check 2, revise 2.")).toBeVisible();

  // Teach the topic, then ask for exam practice: multiple-choice questions, each reason citing a page, on Sonnet.
  await subject.getByRole("button", { name: "Teach me Stroke volume" }).click();
  const main = page.getByRole("main");
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("From your books:");
  await page.getByRole("button", { name: "Exam practice" }).click();
  const exam = main.getByRole("article", { name: "Answer" }).last();
  await expect(exam.getByText("exam practice from these pages, answered by Claude Sonnet")).toBeVisible();
  const cards = exam.getByRole("group", { name: "Check yourself" });
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Fake reason [Heart PDF p. 4].");

  // Two right answers. Trying again does not add more.
  await pick(page, cards.first(), "B");
  await pick(page, cards.nth(1), "C");
  await cards.first().getByRole("button", { name: "Try again" }).click();
  await cards.first().getByRole("button", { name: /^B/ }).click();
  await page.screenshot({ path: "test-results/exam-practice.png", fullPage: true });

  await page.getByRole("button", { name: "My books" }).click();
  const stroke = subject.getByRole("listitem", { name: "Stroke volume" });
  await expect(stroke.getByText("Taught", { exact: true })).toBeVisible();
  await expect(stroke.getByText("2 of 3 right")).toBeVisible();
  await expect(subject.getByText("Still to do before the exam: teach 1, check 2, revise 2.")).toBeVisible();

  // A third right answer, in a new chat for the same topic: the topic is checked.
  await subject.getByRole("button", { name: "Teach me Stroke volume" }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("From your books:");
  await page.getByRole("button", { name: "Exam practice" }).click();
  const again = main.getByRole("article", { name: "Answer" }).last().getByRole("group", { name: "Check yourself" });
  await expect(again).toHaveCount(2);
  await pick(page, again.first(), "B");

  await page.getByRole("button", { name: "My books" }).click();
  await expect(stroke.getByText("Checked", { exact: true })).toBeVisible();
  await expect(stroke.getByText(/of 3 right/)).toHaveCount(0);
  await expect(subject.getByText("Still to do before the exam: teach 1, check 1, revise 2.")).toBeVisible();
  await expect(subject.getByRole("img", { name: "Progress: 1 checked, 1 not started" })).toBeVisible();
  await page.screenshot({ path: "test-results/progress.png", fullPage: true });
});
