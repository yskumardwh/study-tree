import { expect, test, type Page } from "@playwright/test";

// Long chats don't forget their start (13 Dec). Fake provider: answers repeat the question, so long questions
// fill the ~8,000-token window in a few turns; the running note is made by code ("Fake running note …").

// About 1,050 tokens of question in 70 long "words", so the fake answer (20 ms a word) streams quickly.
const LONG = (" " + "x".repeat(59)).repeat(70);

async function ask(page: Page, question: string) {
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("button", { name: "Stop" })).toBeHidden({ timeout: 30_000 });
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Fake answer to:");
}

test("a long chat keeps notes on its start: shown, editable, and Claude can look back at an early question", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const stamp = Date.now();
  for (let i = 1; i <= 9; i++) await ask(page, `long ${stamp} question ${i} [exact:Fact ${i}]${LONG}`);

  const main = page.getByRole("main");
  const bar = main.getByRole("region", { name: "Notes so far" });
  await expect(bar.getByRole("button", { name: /^Notes so far: covers questions 1–\d+/ })).toBeVisible();
  await bar.getByRole("button", { name: /Notes so far/ }).click();
  await expect(bar).toContainText("Fake running note covering questions 1 to");
  await expect(bar.getByRole("list", { name: "Exact" })).toContainText("Fact 1");

  // Edit: your gist stays.
  await bar.getByRole("button", { name: "Edit" }).click();
  const box = bar.getByRole("textbox");
  const text = await box.inputValue();
  await box.fill(text.replace(/^Gist:\n.*$/m, "Gist:\nMy own summary of the start."));
  await bar.getByRole("button", { name: "Save notes" }).click();
  await expect(bar).toContainText("My own summary of the start.");
  await expect(bar.getByRole("button", { name: /edited by you/ })).toBeVisible();

  // Claude opens question 1; the answer says so, and What Claude saw lists it and the notes.
  await ask(page, "what was the very first thing? [lookup:1]");
  const last = main.getByRole("article", { name: "Answer" }).last();
  await expect(last).toContainText(`[opened Q1: Question 1: long ${stamp} question 1`);
  await last.getByRole("button", { name: "What Claude saw" }).click();
  const saw = last.getByRole("region", { name: "What Claude saw" });
  await expect(saw).toContainText("in the notes so far (not word for word)");
  await expect(saw).toContainText("Claude looked back at question 1 and read its full answer.");
  await expect(saw).not.toContainText("left out");
});

test("a short chat shows no notes bar", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await ask(page, `short ${Date.now()}`);
  await ask(page, "and again");
  await expect(page.getByRole("main").getByRole("region", { name: "Notes so far" })).toHaveCount(0);
});
