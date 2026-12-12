import { expect, test, type Page } from "@playwright/test";

// UX review 2026-12-10 (all 13 items approved). Fake provider hooks: "[table]", "[code]", "[diagram]",
// "[bad-diagram]" add that markdown to the fake answer; "Draw a small diagram…" gets a diagram.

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

test("1: a table in an answer shows as a table", async ({ page }) => {
  await newChat(page);
  await ask(page, `table please [table] ${Date.now()}`);
  const table = page.getByRole("main").getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["Text", "Embedding"]);
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(page.getByRole("main").getByText("|---")).toHaveCount(0);
});

test("2–3: greetings don't name the chat or fill the tree; the chat can be renamed", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, "hi");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New chat");
  await ask(page, `what is RAG ${stamp}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`what is RAG ${stamp}`);
  const outline = page.getByRole("list", { name: "Chat outline" });
  await expect(outline.getByRole("button")).toHaveText([`2what is RAG ${stamp}`]); // numbered as in the chat
  await expect(page.getByRole("main").getByText("2 questions, 0 branches")).toBeVisible(); // 11 Dec fix 3: the same count as the numbers

  await page.getByRole("button", { name: "Rename chat" }).click();
  await page.getByRole("textbox", { name: "Chat title" }).fill(`RAG notes ${stamp}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`RAG notes ${stamp}`);
  await expect(page.getByRole("navigation", { name: "Chats" }).getByRole("button", { name: `RAG notes ${stamp}`, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`RAG notes ${stamp}`);
});

test("4, 12: an empty chat says what to do; questions are numbered headings", async ({ page }) => {
  await newChat(page);
  await expect(page.getByText("Ask your first question. Then select any part of an answer to ask about it on the side.")).toBeVisible();
  await ask(page, `numbered one ${Date.now()}`);
  await expect(page.getByText(/^Ask your first question/)).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("heading", { level: 2, name: /^Question 1 numbered one/ })).toBeVisible();
});

test("6: code blocks show their language and copy the code; highlight positions ignore the code bar", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await newChat(page);
  await ask(page, `code please [code] ${Date.now()}`);
  const main = page.getByRole("main");
  await expect(main.locator(".code-bar")).toContainText("python");
  await main.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(main.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('print("hello")');

  // A branch from the words after the code block is found again after a reload.
  const panel = await branchOn(page, 0, "After the code", "what comes after?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  await page.reload();
  await expect.poll(() => markedTexts(page)).toEqual(["After the code"]);
});

test("13: a diagram is drawn; it can be seen bigger and as text; a broken one shows its text", async ({ page }) => {
  await newChat(page);
  await ask(page, `flow please [diagram] ${Date.now()}`);
  const main = page.getByRole("main");
  const drawing = main.getByRole("img", { name: "Diagram" });
  await expect(drawing.locator("svg")).toBeVisible({ timeout: 15_000 });
  await expect(drawing).toContainText("Find chunks");

  await main.getByRole("button", { name: "See bigger" }).click();
  const big = page.getByRole("dialog", { name: "Diagram, bigger" });
  await expect(big).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(big).toBeHidden();

  await main.getByRole("button", { name: "Show as text" }).click();
  await expect(main.locator(".diagram-text")).toContainText('Q["Your question"] --> R["Find chunks"]');

  // The words after a diagram can still start a branch, and are found again.
  const panel = await branchOn(page, 0, "After the diagram", "and then?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  await page.reload();
  await expect.poll(() => markedTexts(page)).toEqual(["After the diagram"]);

  await ask(page, `broken [bad-diagram] ${Date.now()}`);
  await expect(main.getByText("Couldn't draw this diagram. Here is its text.")).toBeVisible({ timeout: 15_000 });
  await expect(main.locator(".diagram-text").last()).toContainText("A[[[ -->");
});

test("13: Draw it asks for a diagram of the latest answer", async ({ page }) => {
  await newChat(page);
  await ask(page, `explain retrieval ${Date.now()}`);
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "Draw it" })).toHaveCount(1);
  await main.getByRole("button", { name: "Draw it" }).click();
  await expect(main.getByRole("heading", { level: 2, name: /Draw a small diagram of your last answer/ })).toBeVisible();
  await expect(main.getByRole("img", { name: "Diagram" }).locator("svg")).toBeVisible({ timeout: 15_000 });
  // That answer has a diagram. (Main page A: older answers have their own tools when you point at them.)
  await expect(main.locator(".msg.assistant.latest").getByRole("button", { name: "Draw it" })).toHaveCount(0);
});

test("9: the message box starts one line high, grows, and Send is grey when empty", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  const box = main.getByRole("textbox", { name: "Your message" });
  await expect(main.getByText("Enter to send, Shift+Enter for a new line")).toBeVisible();
  await expect(main.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  const oneLine = (await box.boundingBox())!.height;
  await box.click();
  await page.keyboard.type("one");
  for (const word of ["two", "three", "four"]) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(word);
  }
  expect((await box.boundingBox())!.height).toBeGreaterThan(oneLine * 2.5);
  await expect(main.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
});

test("10: the sidebar can be hidden and stays hidden after a reload", async ({ page }) => {
  await newChat(page);
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(page.getByRole("navigation", { name: "Chats" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Chats" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(page.getByRole("navigation", { name: "Chats" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Chats" })).toBeVisible();
});

test("10–11: on a laptop window a branch makes room; Esc closes it; From question goes back to the words", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await newChat(page);
  await ask(page, `room one ${Date.now()}`);
  const panel = await branchOn(page, 0, "Fake", "why fake?");
  await expect(page.getByRole("navigation", { name: "Chats" })).toHaveCount(0); // sidebar made room

  // Row 1, "‹ Question 1", goes back to the words in the main chat; they light up.
  await panel.getByRole("button", { name: "Question 1" }).click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.has("branch-flash"))).toBe(true);
  await expect(panel).toBeHidden();

  await page.getByRole("main").getByRole("textbox", { name: "Your message" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Chats" })).toBeVisible(); // and it comes back
});

test("10: on a narrow window a shade sits behind the branch; clicking it closes the branch", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await newChat(page);
  await ask(page, `narrow one ${Date.now()}`);
  const panel = await branchOn(page, 0, "Fake", "why fake?");
  await page.mouse.click(40, 400); // on the shade, left of the panel
  await expect(panel).toBeHidden();
});

test("only the chat scrolls, never the whole page, even in a long chat", async ({ page }) => {
  // Hidden screen-reader labels ("You", "AI", diagram text) once stretched the page in long chats: two scrollbars.
  await page.setViewportSize({ width: 1440, height: 500 });
  await newChat(page);
  const stamp = Date.now();
  for (let i = 1; i <= 5; i++) await ask(page, `long chat ${i} ${stamp}`);
  await ask(page, `and a diagram [diagram] ${stamp}`);
  await expect(page.getByRole("main").getByRole("img", { name: "Diagram" }).locator("svg")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("main").locator(".msgs").evaluate((el) => el.scrollTo(0, 0));
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(500);
});
