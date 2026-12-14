import { expect, test, type Page } from "@playwright/test";

// Step 5: "What I learned" (F5) and the revision page (F6). Fake provider: key points are made from the branch;
// "[topic:X]" in the branch's first question suggests topic X; "[points-fail]" makes it fail.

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

async function branchOn(page: Page, question: string) {
  await page.getByRole("main").getByRole("article", { name: "Answer" }).first().locator("[data-highlightable]")
    .evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const n = walker.nextNode()!;
      const range = document.createRange();
      range.setStart(n, 0);
      range.setEnd(n, 4);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("article", { name: "Answer" }).last()).toContainText(question);
  return panel;
}

test("F5: What I learned makes key points and a topic; the topic can be changed; Make again after more questions", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `learn ${stamp}`);
  const panel = await branchOn(page, `why so? [topic:Topic${stamp}]`);
  await panel.getByRole("button", { name: "What I learned" }).click();
  const card = panel.getByRole("region", { name: "What I learned" });
  await expect(card.getByRole("list", { name: "Key points" }).getByRole("listitem")).toHaveText(["This branch had 2 messages.", "It started from: Fake", "Fake point three."]);
  await expect(card.getByRole("button", { name: /Topic: Topic/ })).toBeVisible();
  await expect(card.getByRole("button", { name: "Make again" })).toHaveCount(0);

  await card.getByRole("button", { name: /Topic: Topic/ }).click();
  await card.getByRole("textbox", { name: "Topic" }).fill(`Mine${stamp}`);
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card.getByRole("button", { name: `Topic: Mine${stamp}` })).toBeVisible();

  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill("and then?");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(card.getByRole("button", { name: "Make again" })).toBeVisible();
  await card.getByRole("button", { name: "Make again" }).click();
  await expect(card.getByRole("list", { name: "Key points" }).getByRole("listitem").first()).toHaveText("This branch had 4 messages.");
  await expect(card.getByRole("button", { name: `Topic: Mine${stamp}` })).toBeVisible(); // your topic is kept

  // Saved with the branch: still there after a reload.
  await page.reload();
  await page.getByRole("main").getByRole("button", { name: /^Branch: / }).first().click();
  await expect(page.getByRole("complementary", { name: "Branch" }).getByRole("region", { name: "What I learned" }).getByRole("list", { name: "Key points" }).getByRole("listitem")).toHaveCount(3);
});

test("F5: a failure shows a message and the button stays", async ({ page }) => {
  await newChat(page);
  await ask(page, `fail ${Date.now()}`);
  const panel = await branchOn(page, "break it [points-fail]");
  await panel.getByRole("button", { name: "What I learned" }).click();
  await expect(panel.getByRole("alert")).toContainText("Couldn't make key points");
  await expect(panel.getByRole("button", { name: "What I learned" })).toBeEnabled();
});

test("F6: the revision page groups branches by topic; Open branch carries on and counts as revised", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `revise ${stamp}`);
  const panel = await branchOn(page, `what is it? [topic:Rev${stamp}]`);
  await panel.getByRole("button", { name: "What I learned" }).click();
  await expect(panel.getByRole("region", { name: "What I learned" }).getByRole("list", { name: "Key points" }).getByRole("listitem")).toHaveCount(3);
  await panel.getByRole("button", { name: "Close branch" }).click();

  await page.getByRole("button", { name: /^Revision/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Revision" })).toBeVisible();
  const group = page.getByRole("region", { name: `Rev${stamp}` });
  const card = group.getByRole("article");
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("list", { name: "Key points" }).getByRole("listitem")).toHaveCount(3);
  await expect(card).toContainText("Not revised yet");
  await expect(card).toContainText(`revise ${stamp}`); // the chat it came from

  // Nothing is 7 days old in a fresh test: the filter shows none of these.
  await page.getByRole("button", { name: "Not revised in 7+ days" }).click();
  await expect(group).toHaveCount(0);
  await page.getByRole("button", { name: "All", exact: true }).click();

  await card.getByRole("button", { name: "Open branch" }).click();
  const opened = page.getByRole("complementary", { name: "Branch" });
  await expect(opened.getByRole("heading", { level: 2 })).toContainText("what is it?");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`revise ${stamp}`);
  await opened.getByRole("button", { name: "Close branch" }).click();
  await page.getByRole("button", { name: /^Revision/ }).first().click();
  await expect(page.getByRole("region", { name: `Rev${stamp}` }).getByRole("article")).toContainText("Revised just now");
});
