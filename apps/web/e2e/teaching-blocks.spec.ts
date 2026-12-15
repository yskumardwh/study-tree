import { expect, test, type Page } from "@playwright/test";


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

async function selectInAnswer(page: Page, answerIndex: number, text: string) {
  await page.getByRole("main").getByRole("article", { name: "Answer" }).nth(answerIndex).locator("[data-highlightable]")
    .evaluate((el, wanted) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(wanted) ?? -1;
        if (i >= 0) {
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + wanted.length);
          window.getSelection()!.removeAllRanges();
          window.getSelection()!.addRange(range);
          return;
        }
      }
      throw new Error(`"${wanted}" is not in the answer`);
    }, text);
}

async function branchOn(page: Page, answerIndex: number, text: string, question: string) {
  await selectInAnswer(page, answerIndex, text);
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("article", { name: "Answer" })).toContainText(question);
  return panel;
}

/** The text of every branch mark the browser paints. */
const markedTexts = (page: Page) =>
  page.evaluate(() => [...(CSS.highlights.get("branch-marks") ?? [])].map((r) => (r as Range).toString()));

// Teaching blocks (12 Dec). Fake provider hooks: "[blocks]" adds a key idea, steps, an example and a watch out;
// "[check]" (and "Give me one check question…") adds a check block; "[bad-check]" one without its answer.

test("B1: blocks are drawn, and branches from words inside them are found again after a reload", async ({ page }) => {
  await newChat(page);
  await ask(page, `how does RAG work [blocks] ${Date.now()}`);
  const answer = page.getByRole("main").getByRole("article", { name: "Answer" }).last();
  await expect(answer.locator(".tb-keyidea")).toContainText("Key idea");
  await expect(answer.locator(".tb-keyidea")).toContainText("Retrieval picks the right text first.");
  await expect(answer.locator(".tb-steps li")).toHaveCount(3);
  await expect(answer.locator(".tb-example")).toContainText("A refund question finds the refund policy chunk.");
  await expect(answer.locator(".tb-watchout")).toContainText("Watch out");
  await expect(answer.locator("pre")).toHaveCount(0); // no block shows as code

  let panel = await branchOn(page, 0, "each chunk with", "why compare?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  panel = await branchOn(page, 0, "refund policy", "which policy?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  panel = await branchOn(page, 0, "After the blocks", "and then?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  await page.reload();
  await expect.poll(async () => (await markedTexts(page)).sort()).toEqual(["After the blocks", "each chunk with", "refund policy"]);
});

test("B4: Check yourself is answered in place; nothing goes into the chat; highlights after it stay put", async ({ page }) => {
  await newChat(page);
  await ask(page, `test me [check] [offer] ${Date.now()}`);
  const main = page.getByRole("main");
  // The answer is saved (its tools show) before you tap. (Until then the options wait: see the 15 Dec test below.)
  await expect(main.getByRole("group", { name: "Answer tools" }).getByRole("button", { name: "Check me" })).toBeVisible();
  const card = main.getByRole("group", { name: "Check yourself" });
  await expect(card).toContainText("Which step finds the best chunks?");
  await expect(card.locator(".tb-why")).toBeHidden();

  await card.getByRole("button", { name: "A Split" }).click();
  await expect(card.locator(".tb-why")).toHaveText("Not quite: B is right. Comparing scores each chunk against the question.");
  await expect(card.getByRole("button", { name: "A Split" })).toHaveClass(/wrong/);
  await expect(card.getByRole("button", { name: "B Compare" })).toHaveClass(/right/);
  await card.getByRole("button", { name: "Try again" }).click();
  await card.getByRole("button", { name: "B Compare" }).click();
  await expect(card.locator(".tb-why")).toHaveText("Right. Comparing scores each chunk against the question.");
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(1);

  // Ask why selects the question, so the usual bubble offers a branch.
  await card.getByRole("button", { name: "Ask why" }).click();
  await expect(page.getByRole("button", { name: "Ask about this" })).toBeVisible();
  await page.keyboard.press("Escape");

  // A branch after the card, made while the card shows its answer, is in the same place after a reload.
  const panel = await branchOn(page, 0, "word-counting", "what trick?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  await page.reload();
  await expect.poll(() => markedTexts(page)).toEqual(["word-counting"]);
});

test("B4 (15 Dec bug): while the answer is still arriving, Check yourself waits; the choice then stays", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(`quiz [check] [slow-tail] ${Date.now()}`);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  // The card is drawn before the answer ends: its options wait, and say why.
  const live = main.locator('article[aria-busy="true"]').getByRole("group", { name: "Check yourself" });
  await expect(live).toBeVisible();
  await expect(live.getByRole("button", { name: "B Compare" })).toBeDisabled();
  await expect(live).toContainText("You can answer when the reply has finished.");

  // Once saved, you can answer, and the choice stays.
  await expect(main.getByRole("group", { name: "Answer tools" }).getByRole("button", { name: "Check me" })).toBeVisible();
  const card = main.getByRole("group", { name: "Check yourself" });
  await expect(card).not.toContainText("You can answer when the reply has finished.");
  await card.getByRole("button", { name: "B Compare" }).click();
  await expect(card.locator(".tb-why")).toHaveText("Right. Comparing scores each chunk against the question.");
  await page.waitForTimeout(1500); // chat naming and list refresh happen in this time
  await expect(card.getByRole("button", { name: "B Compare" })).toHaveClass(/right/);
});

test("B4: a check block without its answer shows as text; B3: Check me asks for one", async ({ page }) => {
  await newChat(page);
  await ask(page, `broken [bad-check] ${Date.now()}`);
  const main = page.getByRole("main");
  await expect(main.getByRole("group", { name: "Check yourself" })).toHaveCount(0);
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Which step finds the best chunks?");

  await main.getByRole("group", { name: "Answer tools" }).getByRole("button", { name: "Check me" }).click();
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(2);
  await expect(main.getByRole("article", { name: "Answer" }).last().getByRole("group", { name: "Check yourself" })).toBeVisible();
});
