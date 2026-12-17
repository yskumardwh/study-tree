import { expect, test, type Page } from "@playwright/test";
import { makePdf, sampleBook } from "../../api/src/testPdf.ts";

/**
 * Phase 1a slice 2 (16 Dec): syllabus to topics, topics to pages. The fake provider makes one topic per line and links
 * a page when its summary shares a longer word with the topic. Free, and the same every run.
 */
const SYLLABUS = [
  "Unit 1 The heart",
  "1. Cardiac muscle and intercalated discs",
  "2. Sinoatrial node and pacemaker",
  "3. Stroke volume",
  "Unit 2 Blood vessels",
  "4. Capillary exchange",
].join("\n");

async function physiologyWithBook(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Heart physiology");
  await page.getByRole("button", { name: "Add subject" }).click();
  const physiology = page.getByRole("region", { name: "Heart physiology" });
  await physiology.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: sampleBook() });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(physiology.getByText(/8 pages read/)).toBeVisible({ timeout: 15_000 });
  return physiology;
}

test("syllabus to topics, linked to the book's pages; fix a topic's pages; edit topics", async ({ page }) => {
  const physiology = await physiologyWithBook(page);
  const syllabus = physiology.getByRole("group", { name: "Heart physiology syllabus" });

  // Paste the syllabus; one call makes the topics, under their units, all not started.
  await syllabus.getByRole("button", { name: "+ Add the syllabus" }).click();
  const form = page.getByRole("form", { name: "Syllabus for Heart physiology" });
  await expect(form.getByText("Making topics is one Claude Sonnet call, about a cent.")).toBeVisible();
  await form.getByLabel("Syllabus text").fill(SYLLABUS);
  await form.getByRole("button", { name: "Make topics" }).click();
  await expect(syllabus.getByRole("status")).toHaveText("4 topics made from the syllabus. Edit any that are wrong, then link them to your books.");
  await expect(syllabus.getByRole("region", { name: "Unit 1 The heart" }).getByRole("listitem")).toHaveCount(3);
  await expect(syllabus.getByRole("region", { name: "Unit 2 Blood vessels" }).getByText("Capillary exchange")).toBeVisible();
  await expect(syllabus.getByText("Not started", { exact: true })).toHaveCount(4);
  await expect(syllabus.getByText("Still to do before the exam: teach 4, check 4, revise 4.")).toBeVisible();

  // Link topics to pages: it asks first, with an estimate.
  await syllabus.getByRole("button", { name: "Link topics to pages" }).click();
  const ask = syllabus.getByRole("group", { name: "Link topics to pages" });
  await expect(ask).toContainText("under $0.01 (an estimate)");
  await ask.getByRole("button", { name: "Link topics" }).click();
  await expect(syllabus.getByRole("status")).toHaveText("3 topics of 4 linked to pages. Check them, and fix any that are wrong.");
  const stroke = syllabus.getByRole("listitem", { name: "Stroke volume" });
  await expect(stroke.getByRole("link")).toHaveText(["p. 4", "p. 5"]);
  expect(await stroke.getByRole("link", { name: "p. 4" }).getAttribute("href")).toMatch(/\/file#page=6$/);
  const capillary = syllabus.getByRole("listitem", { name: "Capillary exchange" });
  await expect(capillary.getByText("No pages yet")).toBeVisible();

  // Choose a page yourself, by the number printed in the book.
  await capillary.getByRole("button", { name: "Change the pages for Capillary exchange" }).click();
  const editor = capillary.getByRole("group", { name: "Pages for Capillary exchange" });
  await editor.getByLabel("Add page").fill("40");
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  await expect(editor.getByRole("alert")).toHaveText("Page 40 is not among the pages read from Heart.");
  await editor.getByLabel("Add page").fill("1");
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  await editor.getByRole("button", { name: "Save pages" }).click();
  await expect(capillary.getByRole("link", { name: "p. 1" })).toHaveAttribute("title", "Chosen by you");

  await page.screenshot({ path: "test-results/syllabus.png", fullPage: true });

  // Edit topics: rename, move, merge, remove, add.
  await syllabus.getByRole("button", { name: "Edit topics" }).click();
  const edit = page.getByRole("group", { name: "Edit topics of Heart physiology" });
  await edit.getByLabel("Topic 1", { exact: true }).fill("Cardiac muscle");
  await edit.getByRole("button", { name: "Merge topic 1 with the next" }).click();
  await expect(edit.getByLabel("Topic 1", { exact: true })).toHaveValue("Cardiac muscle; Sinoatrial node and pacemaker");
  await edit.getByRole("button", { name: "Move topic 3 up" }).click(); // Capillary exchange above Stroke volume
  await edit.getByRole("button", { name: "Remove topic 3" }).click(); // Stroke volume goes
  await edit.getByRole("button", { name: "+ Add a topic" }).click();
  await edit.getByLabel("Topic 3", { exact: true }).fill("Heart sounds");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(syllabus.getByRole("status")).toHaveText("Topics saved.");
  await expect(syllabus.locator(".syl-title")).toHaveText(["Cardiac muscle; Sinoatrial node and pacemaker", "Capillary exchange", "Heart sounds"]);
  // The merged topic kept the pages of both.
  await expect(syllabus.getByRole("listitem", { name: "Cardiac muscle; Sinoatrial node and pacemaker" }).getByRole("link")).toHaveText(["p. 2", "p. 5", "p. 3"]);

  // The Topics page shows the syllabus topics as not started, and leads back here.
  await page.getByRole("button", { name: "Topics" }).first().click();
  const fromSyllabus = page.getByRole("region", { name: "From your syllabus" });
  await expect(fromSyllabus).toContainText("Heart physiology: 3 topics, 3 not started");
  await fromSyllabus.getByRole("button", { name: "Open My books" }).click();
  await expect(page.getByRole("heading", { name: "My books", level: 1 })).toBeVisible();
});

test("the syllabus text can come from a PDF, and a failed call says so", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Commerce");
  await page.getByRole("button", { name: "Add subject" }).click();
  const commerce = page.getByRole("region", { name: "Commerce" });
  await commerce.getByRole("button", { name: "+ Add the syllabus" }).click();
  const form = page.getByRole("form", { name: "Syllabus for Commerce" });
  await form.getByLabel("Take the text from a PDF").setInputFiles({
    name: "syllabus.pdf", mimeType: "application/pdf",
    buffer: makePdf([["Business Studies syllabus for the first year", "Unit 1 Nature of business"], ["Forms of business organisation", "Partnership and its features"]]),
  });
  await expect(form.getByLabel("Syllabus text")).toHaveValue(/Partnership and its features/);
  await form.getByLabel("Syllabus text").fill("Partnership deeds [syllabus-fails]");
  await form.getByRole("button", { name: "Make topics" }).click();
  await expect(form.getByRole("alert")).toHaveText("Couldn't make topics from this syllabus just now. Try again.");
});
