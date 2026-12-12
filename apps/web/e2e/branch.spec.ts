import { expect, test, type Page } from "@playwright/test";

// Fake provider: an answer is "Fake answer to: <what the AI was last sent>".

async function chatWithOneAnswer(page: Page, question: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
  return main;
}

/** Selects `text` inside the last main-chat answer, as a learner dragging over it would. */
async function selectInLastAnswer(page: Page, text: string) {
  await page.getByRole("main").getByRole("article", { name: "Answer" }).last().locator("[data-highlightable]")
    .evaluate((el, wanted) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(wanted) ?? -1;
        if (i >= 0) {
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + wanted.length);
          const sel = window.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
      }
      throw new Error(`"${wanted}" is not in the answer`);
    }, text);
}

test("highlight part of an answer, ask about it in a side branch, and find the branch again", async ({ page }) => {
  const question = `what is RAG ${Date.now()}`;
  const main = await chatWithOneAnswer(page, question);

  await selectInLastAnswer(page, "answer to");
  await page.getByRole("button", { name: "Ask about this" }).click();

  const branch = page.getByRole("complementary", { name: "Branch" });
  await expect(branch.getByRole("heading", { level: 2 })).toHaveText("New branch");
  await expect(branch.getByRole("figure", { name: "You highlighted" }).getByRole("blockquote")).toHaveText("answer to");
  // The main chat stays visible beside the branch.
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(question);

  const box = branch.getByRole("textbox", { name: "Your question about the highlight" });
  await expect(box).toBeFocused();
  await box.fill("why is it fake?");
  await box.press("Enter");

  // The branch is named after the learner's question (F3), and the answer stays in the branch.
  await expect(branch.getByRole("heading", { level: 2 })).toHaveText("why is it fake?");
  await expect(branch.getByRole("article", { name: "Answer" })).toContainText("why is it fake?");
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(1);
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(question);

  // Close it, then reopen it from the link under the answer; after a reload too.
  await branch.getByRole("button", { name: "Close branch" }).click();
  await expect(branch).toBeHidden();
  await main.getByRole("button", { name: "Branch: why is it fake?" }).click();
  await expect(branch.getByRole("article", { name: "Answer" })).toContainText("why is it fake?");

  await page.reload();
  await main.getByRole("button", { name: "Branch: why is it fake?" }).click();
  await expect(branch.getByRole("figure", { name: "You highlighted" }).getByRole("blockquote")).toHaveText("answer to");
  await expect(branch.getByRole("article", { name: "Your message" })).toHaveText("Youwhy is it fake?");
});

test("a branch can be renamed", async ({ page }) => {
  const main = await chatWithOneAnswer(page, `rename test ${Date.now()}`);
  await selectInLastAnswer(page, "Fake");
  await page.getByRole("button", { name: "Ask about this" }).click();
  const branch = page.getByRole("complementary", { name: "Branch" });
  await branch.getByRole("textbox", { name: "Your question about the highlight" }).fill("first question");
  await branch.getByRole("button", { name: "Send", exact: true }).click();
  await expect(branch.getByRole("heading", { level: 2 })).toHaveText("Fake: first question");

  await branch.getByRole("button", { name: "More" }).click();
  await branch.getByRole("menuitem", { name: "Rename branch" }).click();
  await branch.getByRole("textbox", { name: "Branch title" }).fill("Chunk sizes");
  await branch.getByRole("button", { name: "Save", exact: true }).click();
  await expect(branch.getByRole("heading", { level: 2 })).toHaveText("Chunk sizes");
  await expect(main.getByRole("button", { name: "Branch: Chunk sizes" })).toBeVisible();
});

test("only text inside an answer can start a branch", async ({ page }) => {
  const question = `selection test ${Date.now()}`;
  const main = await chatWithOneAnswer(page, question);
  // Selecting the learner's own question offers nothing.
  await main.getByRole("article", { name: "Your message" }).locator(".q-text").evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await expect(page.getByRole("button", { name: "Ask about this" })).toBeHidden();
  // Selecting inside the answer does; clearing the selection hides it again.
  await selectInLastAnswer(page, "Fake");
  await expect(page.getByRole("button", { name: "Ask about this" })).toBeVisible();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(page.getByRole("button", { name: "Ask about this" })).toBeHidden();
});

test("on a narrow window the branch opens over the chat", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await chatWithOneAnswer(page, `narrow ${Date.now()}`);
  await selectInLastAnswer(page, "Fake");
  await page.getByRole("button", { name: "Ask about this" }).click();
  const branch = page.getByRole("complementary", { name: "Branch" });
  await expect(branch).toBeVisible();
  const box = await branch.boundingBox();
  expect(box && Math.round(box.x + box.width)).toBe(900);
  await expect(branch).toHaveCSS("position", "fixed");
});

test("a second branch can be asked while the first is still answering", async ({ page }) => {
  // Each thread has its own answer in progress: one branch never blocks (or stops) another.
  await chatWithOneAnswer(page, `parallel ${Date.now()}`);
  const branch = page.getByRole("complementary", { name: "Branch" });
  await selectInLastAnswer(page, "Fake");
  await page.getByRole("button", { name: "Ask about this" }).click();
  await branch.getByRole("textbox", { name: "Your question about the highlight" }).fill("first branch question here");
  await branch.getByRole("textbox", { name: "Your question about the highlight" }).press("Enter");
  await expect(branch.getByRole("button", { name: "Stop" })).toBeVisible(); // still answering
  await branch.getByRole("button", { name: "Close branch" }).click();

  await selectInLastAnswer(page, "answer");
  await page.getByRole("button", { name: "Ask about this" }).click();
  await expect(branch.getByRole("heading", { level: 2 })).toHaveText("New branch");
  await expect(branch.getByRole("button", { name: "Stop" })).toBeHidden(); // the other branch's answer is not ours
  await branch.getByRole("textbox", { name: "Your question about the highlight" }).fill("second branch question here");
  await branch.getByRole("textbox", { name: "Your question about the highlight" }).press("Enter");
  await expect(branch.getByRole("article", { name: "Answer" })).toContainText("second branch question here");

  // The first branch finished on its own.
  await page.getByRole("main").getByRole("button", { name: "Branch: first branch question here" }).click();
  await expect(branch.getByRole("article", { name: "Answer" })).toContainText("first branch question here");
  await expect(branch.getByRole("article", { name: "Answer" })).not.toHaveAttribute("aria-busy", "true");
});
