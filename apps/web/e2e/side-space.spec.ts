import { expect, test, type Page } from "@playwright/test";

// Side space (11 Dec): A margin branch, 1 wide figures, 2 key points as sticky notes, 3 quick questions.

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

test("A: on a wide screen the branch is a card in the margin, beside its highlight; the column keeps its width", async ({ page }) => {
  await newChat(page);
  await ask(page, `margin ${Date.now()}`);
  const col = page.getByRole("main").locator(".col");
  const before = (await col.boundingBox())!;
  await select(page);
  await page.getByRole("button", { name: "Ask about this" }).click();
  const card = branch(page);
  await expect(card).toHaveClass(/as-card/);
  await expect(page.locator(".mb-arrow")).toBeVisible();
  const after = (await col.boundingBox())!;
  expect(Math.round(after.width)).toBe(Math.round(before.width)); // the chat does not shrink
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThan(after.x + after.width); // beside the column, not over it
  const mark = (await page.getByRole("main").getByRole("article", { name: "Answer" }).first().locator("[data-highlightable]").boundingBox())!;
  expect(box.y).toBeLessThanOrEqual(mark.y + 20); // level with the highlight
  expect(box.y + box.height).toBeGreaterThan(mark.y);
  await card.getByRole("textbox", { name: "Your question about the highlight" }).fill("why?");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect(card.getByRole("article", { name: "Answer" })).toContainText("why?");
  await card.getByRole("button", { name: "Close branch" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator(".twig")).toHaveCount(1); // back to a leaf in the margin
});

test("A: where there is no room the branch is still the side panel", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await newChat(page);
  await ask(page, `narrow ${Date.now()}`);
  await select(page);
  await page.getByRole("button", { name: "Ask about this" }).click();
  await expect(branch(page)).not.toHaveClass(/as-card/);
  await expect(page.locator(".mb-arrow")).toHaveCount(0);
});

test("1: long code spreads into the left margin; short code stays in the column; no sideways scrolling", async ({ page }) => {
  await newChat(page);
  await ask(page, `wide [long-code] ${Date.now()}`);
  await ask(page, `short [code] ${Date.now()}`);
  const main = page.getByRole("main");
  const wide = main.locator(".code-block").first();
  await expect(wide).toHaveClass(/bleed/);
  await expect(main.locator(".code-block").last()).not.toHaveClass(/bleed/);
  const text = (await main.getByRole("article", { name: "Answer" }).first().locator("p").first().boundingBox())!;
  const code = (await wide.boundingBox())!;
  expect(code.x).toBeLessThan(text.x - 100);
  const col = (await main.locator(".col").boundingBox())!;
  expect(Math.round(code.x + code.width)).toBeLessThanOrEqual(Math.round(col.x + col.width) + 3); // the right side stays free
  const scroll = await main.locator(".msgs").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(scroll).toBeLessThanOrEqual(0);
});

test("2: a branch's key points show in its peek", async ({ page }) => {
  await newChat(page);
  await ask(page, `notes ${Date.now()}`);
  await select(page);
  await page.getByRole("button", { name: "Ask about this" }).click();
  await branch(page).getByRole("textbox", { name: "Your question about the highlight" }).fill("note me");
  await branch(page).getByRole("button", { name: "Send", exact: true }).click();
  await branch(page).getByRole("button", { name: "What I learned" }).click();
  await expect(branch(page).getByRole("region", { name: "What I learned" }).getByRole("list", { name: "Key points" }).getByRole("listitem")).toHaveCount(3);
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  await page.locator(".twig").click();
  const peek = page.getByRole("dialog", { name: /Branches from/ });
  await expect(peek.locator(".peek-points li")).toHaveText(["This branch had 2 messages.", "It started from: Fake", "Fake point three."]);
  await peek.locator(".peek-open").click();
  await expect(branch(page)).toBeVisible();
});

test("3: quick questions make a branch and ask in one click", async ({ page }) => {
  await newChat(page);
  await ask(page, `quick ${Date.now()}`);
  await select(page);
  await page.getByRole("button", { name: "Explain simply" }).click();
  await expect(branch(page).getByRole("article", { name: "Answer" })).toContainText("Explain “Fake” in simple words.");
  await expect(branch(page).getByRole("heading", { level: 2 })).toContainText("Explain “Fake” in simple words.");
  await branch(page).getByRole("button", { name: "Close branch" }).click();

  await ask(page, `second ${Date.now()}`);
  await select(page, 1, 11);
  await page.locator(".ask-float").getByRole("button", { name: "Draw it", exact: true }).click();
  await expect(branch(page).getByRole("article", { name: "Answer" })).toContainText("Draw a small diagram of “Fake answer”.");
  await expect(branch(page).locator(".diagram-svg svg")).toBeVisible({ timeout: 15000 }); // mermaid loads on first use
});
