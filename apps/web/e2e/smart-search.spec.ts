import { expect, test } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * Part B (19 Dec): smarter search in My books. The browser tests run with free stand-ins for Voyage (EMBEDDER=fake),
 * so preparing a book here costs nothing. The setting is shared by every test on the one test server, so this test
 * never really turns it on (that would change other tests' answers while they run): the "On" reply is stood in for.
 * Answers with smarter search on are tested on the server (smart-search.test.ts).
 */
test("a subject's books are prepared once, with the estimate shown first", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Smart physiology");
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Smart physiology", exact: true });
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]) });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });

  const panel = page.getByRole("region", { name: "Smarter search" });
  const row = panel.getByRole("listitem").filter({ hasText: "Smart physiology" });
  // 14 teaching pages: the review page is never sent.
  await expect(row).toContainText("0 of 14 pages prepared");
  await expect(panel.getByRole("checkbox", { name: "On" })).not.toBeChecked();
  const prepare = row.getByRole("button", { name: /Prepare 14 pages \(under \$0\.01; free inside Voyage's free tokens\)/ });
  await expect(prepare).toBeVisible();
  await page.screenshot({ path: "test-results/smart-search-before.png", fullPage: true });

  await prepare.click();
  await expect(row).toContainText("14 of 14 pages prepared");
  await expect(row.getByRole("button")).toHaveCount(0);

  // Turning it on: the server's reply is stood in for (see above).
  await page.route("**/api/smart-search", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const now = (await (await page.request.get("/api/smart-search")).json()) as object;
    await route.fulfill({ json: { ...now, on: true } });
  });
  await panel.getByRole("checkbox", { name: "On" }).click();
  await expect(panel.getByRole("checkbox", { name: "On" })).toBeChecked();
  await expect(panel).toContainText("New books are prepared as soon as they are read.");
  await page.screenshot({ path: "test-results/smart-search-on.png", fullPage: true });
});
