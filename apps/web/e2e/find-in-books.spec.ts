import { expect, test } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * Phase 1a slice 3 (16 Dec): "Find in my books". The book is the search answer-key pages, made in code. The fake
 * provider's textbook terms stand in for Claude Haiku's; nothing is billed.
 */
test("find pages in a subject's books, with and without textbook terms", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Search physiology");
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Search physiology" });
  // No box until a book has been read.
  await expect(subject.getByRole("search")).toHaveCount(0);
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({
    name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]),
  });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });

  const find = subject.getByRole("search");
  const results = subject.getByRole("region", { name: "Pages found" });
  // Plain words: free, the matching words marked in each piece of page.
  await find.getByLabel("Find in my books").fill("dicrotic notch");
  await find.getByRole("button", { name: "Find" }).click();
  await expect(results.getByRole("status")).toHaveText("Best page of 14 for “dicrotic notch”.");
  const first = results.getByRole("listitem").first();
  await expect(first.getByRole("link")).toHaveText("PDF page 4");
  expect(await first.getByRole("link").getAttribute("href")).toMatch(/\/file#page=4$/);
  await expect(first.locator("mark")).toHaveText(["dicrotic", "notch"]);

  // Everyday words: with textbook terms, the pacemaker page comes first, and the terms are shown.
  await find.getByLabel("Find in my books").fill("What makes the heartbeat start on its own?");
  await find.getByLabel(/Also look for textbook terms/).check();
  await find.getByRole("button", { name: "Find" }).click();
  await expect(results.getByRole("status")).toContainText("Also looked for: sinoatrial node, pacemaker cells, autorhythmicity.");
  await expect(results.getByRole("listitem").first().getByRole("link")).toHaveText("PDF page 2");
  await page.screenshot({ path: "test-results/find-in-books.png", fullPage: true });

  // Nothing found says so; review pages are never searched.
  await find.getByLabel(/Also look for textbook terms/).uncheck();
  await find.getByLabel("Find in my books").fill("quantum chromodynamics");
  await find.getByRole("button", { name: "Find" }).click();
  await expect(results.getByRole("status")).toHaveText("No page has these words. 14 pages searched; review and key-term pages are left out.");

  // If the terms call fails, the student's words are still searched.
  await find.getByLabel(/Also look for textbook terms/).check();
  await find.getByLabel("Find in my books").fill("dicrotic notch [terms-fails]");
  await find.getByRole("button", { name: "Find" }).click();
  await expect(results.getByRole("alert")).toHaveText("Couldn't find textbook terms just now. Searched your words only.");
  await expect(results.getByRole("listitem").first().getByRole("link")).toHaveText("PDF page 4");
});
