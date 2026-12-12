import { expect, test, type Page } from "@playwright/test";

// UI pass 2, 10 Dec (items 1–8, with 4a and the study week). Fake provider: Claude's name for a chat is the first
// 6 words of its first real question, with the emoji 🌱; "[sections]" adds three headings to the answer.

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
  return page.getByRole("main").getByRole("article", { name: "Answer" }).nth(answerIndex).locator("[data-highlightable]")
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
          const box = range.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom };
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

const chats = (page: Page) => page.getByRole("navigation", { name: "Chats" });

test("1: your question is a title strip; Claude's headings stay at reading size", async ({ page }) => {
  await newChat(page);
  await ask(page, `explain chunking [sections] ${Date.now()}`);
  const q = page.getByRole("main").getByRole("heading", { level: 2 }).filter({ hasText: "explain chunking" });
  expect(await q.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(239, 237, 230)");
  const answer = page.getByRole("main").getByRole("article", { name: "Answer" }).last();
  const sizes = await answer.evaluate((el) => ({
    heading: getComputedStyle(el.querySelector("h2")!).fontSize,
    body: getComputedStyle(el.querySelector("p")!).fontSize,
  }));
  expect(sizes.heading).toBe(sizes.body);
});

test("2: a branch gets a leaf in the margin; its peek opens it; with the card open the leaf is small", async ({ page }) => {
  await newChat(page);
  await ask(page, `margin tabs ${Date.now()}`);
  const panel = await branchOn(page, 0, "Fake", "why tabs?");
  await panel.getByRole("button", { name: "Close branch" }).click();
  const twig = page.locator(".twig");
  await expect(twig.locator(".leaf")).toHaveCount(1);
  await twig.click();
  const peek = page.getByRole("dialog", { name: "Branches from “Fake”" });
  await expect(peek.locator(".peek-name")).toHaveText("Fake: why tabs?"); // a short question is joined to the highlighted words
  await expect(peek.locator(".peek-ans")).toContainText("Fake answer to:");
  await peek.getByRole("button", { name: /Fake: why tabs?/ }).click();
  await expect(panel).toBeVisible();
  await expect(peek).toHaveCount(0);
  await expect(page.locator(".twig.compact")).toHaveCount(1); // the card fills the margin
  await expect(page.locator(".mb-arrow")).toBeVisible();
});

test("3: a long answer's sections are in the outline and take you there", async ({ page }) => {
  await newChat(page);
  await ask(page, `sections please [sections] ${Date.now()}`);
  const outline = chats(page).getByRole("list", { name: "Chat outline" });
  await expect(outline.locator(".t-sec")).toHaveText(["What it is", "Why it matters", "How to pick a size"]);
  for (let i = 0; i < 6; i++) await ask(page, `filler ${i} ${Date.now()}`);
  // Design review, refine 3: sections show only under the question you are reading.
  await expect(outline.locator(".t-sec")).toHaveCount(0);
  await outline.getByRole("button", { name: /sections please/ }).click();
  await outline.getByRole("button", { name: "How to pick a size" }).click();
  await expect(page.getByRole("main").getByRole("heading", { name: "How to pick a size" })).toBeInViewport();
});

test("4a: Claude names the chat and picks its emoji; your own name wins", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `hello`);
  await ask(page, `tell me about db${stamp} indexes and more today`);
  const named = `tell me about db${stamp} indexes and`;
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(named);
  await expect(page.locator(".head-title .h-emo")).toHaveText("🌱");
  await expect(chats(page).getByRole("button", { name: `Change the emoji of ${named}` }))
    .toHaveText("🌱");
});

test("5: Ask about this sits above the selection", async ({ page }) => {
  await newChat(page);
  await ask(page, `above please ${Date.now()}`);
  await ask(page, `second ${Date.now()}`);
  const sel = await selectInAnswer(page, 1, "Fake");
  const button = await page.getByRole("button", { name: "Ask about this" }).boundingBox();
  expect(button!.y + button!.height).toBeLessThanOrEqual(sel.top);
});

test("6: on a phone the sidebar opens over the chat and a branch fills the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  await expect(chats(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(chats(page)).toBeVisible();
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await expect(chats(page)).toHaveCount(0); // the drawer closes
  await ask(page, `phone ${Date.now()}`);
  const panel = await branchOn(page, 0, "Fake", "on a phone?");
  const box = await panel.boundingBox();
  expect(box!.width).toBe(390);
  await panel.getByRole("button", { name: "Back to the chat" }).click();
  await expect(panel).toBeHidden();
});

test("7: the branch can be made wider, and keeps its width", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 }); // side-space A: wider windows open a margin card instead
  await newChat(page);
  await ask(page, `resize ${Date.now()}`);
  const panel = await branchOn(page, 0, "Fake", "wider?");
  const before = (await panel.boundingBox())!.width;
  const edge = panel.getByRole("separator", { name: "Resize the branch" });
  await edge.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
  const after = (await panel.boundingBox())!.width;
  expect(after).toBeGreaterThan(before + 60);
  await page.reload();
  await page.getByRole("main").locator(".branch-note").first().click();
  expect(Math.abs((await panel.boundingBox())!.width - after)).toBeLessThan(3);
});

test("8a, 8d: pick up where you left off; you are here", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `first place ${stamp}`);
  await expect(chats(page).locator(".here-tag")).toHaveText("You are here");
  await page.waitForTimeout(600); // the place is saved a moment after you stop
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const card = page.getByRole("button", { name: `Pick up where you left off: first place ${stamp}` });
  await expect(card).toContainText(`Continue: first place ${stamp}`); // refine 2: one quiet line once you have moved on
  await card.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`first place ${stamp}`);
});

test("8b: Ctrl+K finds a question and opens its chat", async ({ page }) => {
  await newChat(page);
  const word = `zebra${Date.now()}`;
  await ask(page, `what about ${word}`);
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New chat");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search" });
  await dialog.getByRole("textbox").fill(word);
  await expect(dialog.getByRole("option").first()).toContainText(word);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`what about ${word}`);
});

test("8c: chats can be pinned and get an emoji you pick", async ({ page }) => {
  await newChat(page);
  const name = `pin me ${Date.now()}`;
  await ask(page, name);
  const row = chats(page).locator("li").filter({ has: page.locator(".chat-link", { hasText: name }) });
  await expect(row.locator(".c-meta")).toHaveText("1 question, 0 branches"); // design review 3.4: no sprig drawing
  await row.getByRole("button", { name: `Pin ${name}` }).click();
  const pinned = chats(page).locator("section").filter({ has: page.getByRole("heading", { name: "Pinned" }) });
  await expect(pinned.locator(".chat-link", { hasText: name })).toBeVisible();
  await pinned.getByRole("button", { name: `Change the emoji of ${name}` }).click();
  await page.getByRole("button", { name: "Use 🧠" }).click();
  await expect(pinned.getByRole("button", { name: `Change the emoji of ${name}` })).toHaveText("🧠");
  await pinned.getByRole("button", { name: `Unpin ${name}` }).click(); // leave the list as it was for other tests
});

test("8e, 8f: the study week; Ctrl+B folds the sidebar to a rail", async ({ page }) => {
  await newChat(page);
  await ask(page, `week ${Date.now()}`);
  const week = page.getByLabel("Your study week");
  await expect(week.locator(".w-day.today.asked")).toHaveCount(1);
  const letters = await week.locator(".w-day").allTextContents(); // sidebar look B: day letters, today last
  expect(letters).toHaveLength(7);
  expect(letters[6]).toBe("SMTWTFS"[new Date().getDay()]);
  await expect(week).toContainText(/[1-7] days? this week/);
  await page.keyboard.press("Control+b");
  await expect(chats(page)).toHaveCount(0);
  const rail = page.getByRole("navigation", { name: "Chat shortcuts" });
  await expect(rail).toBeVisible();
  await page.keyboard.press("Control+b");
  await expect(chats(page)).toBeVisible();
});

test("sidebar look B: a long chat name shows in full on two lines, not cut at half width", async ({ page }) => {
  await newChat(page);
  const name = `how does vector search ranking work ${Date.now()}`; // Claude (fake) keeps the first 6 words
  await ask(page, name);
  const link = chats(page).locator(".chat-link", { hasText: "how does vector search ranking work" }).first();
  await expect(link).toBeVisible();
  const fits = await link.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.getBoundingClientRect().width > 160);
  expect(fits).toBe(true);
  expect(await page.locator(".side").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(29, 56, 50)");
});
