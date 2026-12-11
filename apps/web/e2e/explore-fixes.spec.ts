import { expect, test, type Page } from "@playwright/test";

// 11 Dec, night: fixes 1-5 and ideas A (one-click replies), B (test me), C (key points for all), D (text size).

async function newChat(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New chat");
}

async function ask(page: Page, question: string) {
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
}

async function select(page: Page, n = 0, len = 4) {
  await page.getByRole("main").getByRole("article", { name: "Answer" }).nth(n).locator("[data-highlightable]")
    .evaluate((el, len) => {
      const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
      const r = document.createRange();
      r.setStart(t, 0);
      r.setEnd(t, len);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    }, len);
}

const branch = (page: Page) => page.getByRole("complementary", { name: "Branch" });

async function branchWith(page: Page, n: number, question: string) {
  await select(page, n);
  await page.getByRole("button", { name: "Ask about this" }).click();
  await branch(page).getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await branch(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(branch(page).getByRole("article", { name: "Answer" }).last()).toContainText(question);
}

test("1: search finds answers and a branch by a question asked in it", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `walrus ${stamp}`);
  await branchWith(page, 0, `narwhal ${stamp}`);
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("textbox").fill(`narwhal ${stamp}`);
  await expect(search.getByRole("option").filter({ hasText: "Branch" }).first()).toBeVisible();
  await search.getByRole("textbox").fill(`walrus ${stamp}`);
  await expect(search.getByRole("option").filter({ hasText: "Answer" }).first()).toContainText(`Fake answer to: walrus ${stamp}`);
});

test("2: a branch you leave without asking is removed; one with a question stays", async ({ page }) => {
  await newChat(page);
  await ask(page, `empty branch ${Date.now()}`);
  await select(page, 0);
  await page.getByRole("button", { name: "Ask about this" }).click();
  await expect(branch(page)).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: /^Branch: / })).toHaveCount(1);
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  await expect(page.getByRole("main").getByRole("button", { name: /^Branch: / })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("main").getByRole("button", { name: /^Branch: / })).toHaveCount(0);
});

test("3, 5, A: one count everywhere; an offer becomes a button; a 'yes' shows what it said yes to", async ({ page }) => {
  await newChat(page);
  await ask(page, "hi");
  await ask(page, `offer me [offer] ${Date.now()}`);
  await expect(page.locator(".head-meta")).toContainText("2 questions");
  const offer = page.getByRole("button", { name: /Yes Show how embeddings replace the word-counting trick/ });
  await expect(offer).toBeVisible();
  await offer.click();
  await expect(page.getByRole("main").locator("article.msg.user .q-text").last()).toHaveText("Show how embeddings replace the word-counting trick.");
  await expect(page.locator(".head-meta")).toContainText("3 questions");

  await ask(page, `again [offer] ${Date.now()}`);
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill("yes");
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.locator("article.msg.user .q-text").last()).toHaveText("yes → Show how embeddings replace the word-counting trick");
});

test("B, C: key points for all asks first; Test me asks 3 questions and checks the replies", async ({ page }) => {
  await newChat(page);
  await ask(page, `quiz me ${Date.now()}`);
  await branchWith(page, 0, "tell me more");
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  await page.locator(".rev-btn").click();
  const makeAll = page.getByRole("button", { name: /^Make key points for all \d+$/ });
  await makeAll.click();
  await expect(page.getByText(/This makes \d+ Claude calls?, one per branch/)).toBeVisible();
  await page.getByRole("button", { name: "Make them" }).click();
  await expect(page.getByText(/Made key points for \d+ branch/)).toBeVisible();

  await page.getByRole("article", { name: "Fake: tell me more" }).first().getByRole("button", { name: "Test me" }).click();
  const quiz = branch(page).getByRole("form", { name: "Test me" });
  await expect(quiz.getByRole("textbox")).toHaveCount(3);
  await quiz.getByRole("textbox").nth(0).fill("I highlighted Fake");
  await quiz.getByRole("button", { name: "Check my answers" }).click();
  await expect(quiz.getByText("1 of 3 right")).toBeVisible();
  await expect(quiz.locator("li.q-right")).toHaveCount(1);
  await expect(quiz.getByText("Counted as revised.")).toBeVisible();
});

test("D: larger text widens the column and is remembered", async ({ page }) => {
  await newChat(page);
  await ask(page, `size ${Date.now()}`);
  const answer = page.getByRole("main").getByRole("article", { name: "Answer" }).first().locator(".answer");
  const before = await answer.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  await page.getByRole("button", { name: "Large text" }).click();
  await expect(page.getByRole("button", { name: "Large text" })).toHaveAttribute("aria-pressed", "true");
  expect(await answer.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThan(before);
  await page.reload();
  await expect(page.getByRole("button", { name: "Large text" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Large text" }).click();
});

test("4: on a phone the chat name keeps its line and the leaves are hidden", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  for (const q of ["one", "two", "three"]) await ask(page, `phone ${q} ${Date.now()}`);
  const title = page.getByRole("heading", { level: 1 });
  expect((await title.boundingBox())!.width).toBeGreaterThan(120);
  await expect(page.getByRole("button", { name: /folded · Unfold all/ })).toBeVisible();
});
