import { expect, test } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * Phase 1a slice 4 (16 Dec): Teach me this topic, follow-up questions from the best pages, Explain better.
 * The fake provider cites the page labels it is given; on the fast model it reports "fake-fast". Nothing is billed.
 */
test("teach a topic from its pages, answer a follow-up from search, explain it better", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Teach physiology");
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Teach physiology", exact: true });
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]) });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });
  await subject.getByRole("button", { name: "+ Add the syllabus" }).click();
  await page.getByLabel("Syllabus text").fill("Unit 1 The heart\nStroke volume\nGlomerular filtration");
  await page.getByRole("button", { name: "Make topics" }).click();
  await subject.getByRole("button", { name: "Link topics to pages" }).click();
  await subject.getByRole("button", { name: "Link topics", exact: true }).click();
  await expect(subject.getByRole("listitem", { name: "Stroke volume" }).getByRole("link")).toHaveCount(3);

  // Teach me: a new chat for the topic opens and its first answer comes from the topic's pages, on Sonnet.
  await subject.getByRole("button", { name: "Teach me Stroke volume" }).click();
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: /Teach me: Stroke volume/ })).toBeVisible();
  const first = main.getByRole("article", { name: "Answer" }).last();
  await expect(first).toContainText("From your books: [Heart PDF p. 4] [Heart PDF p. 6] [Heart PDF p. 7].");
  await expect(first.getByText("the pages linked to this topic, answered by Claude Sonnet")).toBeVisible();
  await expect(first.getByRole("link", { name: "Heart PDF p. 6", exact: true })).toHaveAttribute("href", /\/file#page=6$/);
  // Numbered sources (20 Dec): the labels read as small numbers after the full stop, each opening its page; the pages
  // the answer cites are listed in the same order. The label text stays in the page (hidden), so highlights don't move.
  const cite = first.locator("sup.cite");
  await expect(cite).toHaveText("1,2,3");
  await expect(cite.getByRole("link", { name: "Source 2: Heart PDF p. 6" })).toHaveAttribute("href", /\/file#page=6$/);
  await expect(first.locator(".cite-label").first()).toHaveText(" [Heart PDF p. 4]");
  await expect(first.locator(".cite-label").first()).toHaveAttribute("aria-hidden", "true");
  await expect(first.getByRole("list", { name: "Sources" }).getByRole("listitem")).toHaveText(["Heart PDF p. 4", "Heart PDF p. 6", "Heart PDF p. 7"]);
  await page.screenshot({ path: "test-results/numbered-sources.png" });
  // A book chat says where its answers come from, and has no web search switch.
  await expect(page.getByRole("note").filter({ hasText: "From your books: Teach physiology · Stroke volume" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Web search/ })).toHaveCount(0);
  // Sonnet's answer has no Explain better.
  await expect(first.getByRole("button", { name: "Explain better" })).toHaveCount(0);

  // A follow-up: the best pages for the question, on Haiku.
  await main.getByRole("textbox", { name: "Your message" }).fill("What makes the heartbeat start on its own?");
  await main.getByRole("button", { name: "Send", exact: true }).click();
  const quick = main.getByRole("article", { name: "Answer" }).last();
  await expect(quick.getByText("the best pages for this question, answered by Claude Haiku")).toBeVisible();
  await expect(quick.getByRole("listitem").first()).toHaveText("Heart PDF p. 2");
  await page.screenshot({ path: "test-results/teach.png", fullPage: true });

  // Explain better: the same pages on Sonnet; the quick answer is kept as version 1.
  await quick.getByRole("button", { name: "Explain better" }).click();
  const better = main.getByRole("article", { name: "Answer" }).last();
  await expect(better.getByText("the same pages, explained again, answered by Claude Sonnet")).toBeVisible();
  await expect(better.getByText("Version 2 of 2")).toBeVisible();
  await expect(better.getByRole("listitem").first()).toHaveText("Heart PDF p. 2");

  // The topic now shows as taught.
  await page.getByRole("button", { name: "My books" }).click();
  await expect(subject.getByRole("listitem", { name: "Stroke volume" }).getByText("Taught", { exact: true })).toBeVisible();

  // A topic the books don't cover: the answer says it is not from your material.
  await subject.getByRole("button", { name: "Teach me Glomerular filtration" }).click();
  const none = main.getByRole("article", { name: "Answer" }).last();
  await expect(none).toContainText("Not in your material.");
  await expect(none.getByText("No page in your books matched, so this answer is not from your material.")).toBeVisible();
});
