import { expect, test, type Page } from "@playwright/test";

// Web search (13 Dec). Fake AI: "[search]" searches once and cites two made-up pages (no real search, no cost).

async function ask(page: Page, question: string) {
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
}

test("switch web search on for a chat: Claude searches, the answer lists its sources, the cost counts the search", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await ask(page, `first ${Date.now()}`);
  await expect(main.getByRole("article", { name: "Answer" })).toContainText("Fake answer to: first");

  const toggle = page.getByRole("button", { name: /Web search/ });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveAccessibleName("Web search: on");

  await ask(page, "what changed this year? [search]");
  await expect(main.getByRole("status").filter({ hasText: "Search" })).toBeVisible();
  const last = main.getByRole("article", { name: "Answer" }).last();
  await expect(last).toContainText("As the first page says [1], and the second [2].");
  const sources = last.getByRole("list", { name: "Sources from the web" });
  await expect(sources.getByRole("link", { name: "Fake source one" })).toHaveAttribute("href", "https://example.com/fake-source-one");
  await expect(sources.getByRole("link", { name: "Fake source one" })).toHaveAttribute("target", "_blank");
  await expect(sources).toContainText("example.org");
  await expect(page.locator(".head-cost")).toContainText("1 search ·");

  await last.getByRole("button", { name: "What Claude saw" }).click();
  const saw = last.getByRole("region", { name: "What Claude saw" });
  await expect(saw).toContainText("Searched for: “fake search 1”.");
  await expect(saw).toContainText("not sent, because web search is on");

  // Stays on after reopening; off again means no search.
  await page.reload();
  await expect(page.getByRole("button", { name: /Web search/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /Web search/ }).click();
  await expect(page.getByRole("button", { name: /Web search/ })).toHaveAttribute("aria-pressed", "false");
  await ask(page, "again [search]");
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("[search off]");
});
