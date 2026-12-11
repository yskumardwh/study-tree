import { expect, test, type Page } from "@playwright/test";

// Long chats (11 Dec): 1a older exchanges fold, 1b the question stays in view, 2a one numbered note per highlight, 2b tabs.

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
const folded = (page: Page) => page.getByRole("main").locator("article.msg.user.folded");

async function branchWith(page: Page, n: number, question: string) {
  await select(page, n);
  await page.getByRole("button", { name: "Ask about this" }).click();
  await branch(page).getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await branch(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(branch(page).getByRole("article", { name: "Answer" }).last()).toContainText(question);
}

test("1a: all but the last two questions fold to one line; click, Unfold all and Fold older", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  for (let i = 1; i <= 4; i++) await ask(page, `q${i} ${stamp}`);
  await expect(folded(page)).toHaveCount(2);
  const first = folded(page).first();
  await expect(first.locator(".q-text")).toHaveText(`q1 ${stamp}`);
  await expect(first.locator(".gist")).toHaveText(`Fake answer to: q1 ${stamp}`);
  await expect(page.getByRole("main").getByRole("article", { name: "Answer" })).toHaveCount(2);
  await first.getByRole("button").first().click();
  await expect(folded(page)).toHaveCount(1);
  await page.getByRole("button", { name: /Unfold all/ }).click();
  await expect(folded(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Fold older" }).click();
  await expect(folded(page)).toHaveCount(2);
  // A new question folds the next older one.
  await ask(page, `q5 ${stamp}`);
  await expect(folded(page)).toHaveCount(3);
});

test("1a: a folded question keeps its branches: a chip opens the branch and unfolds it; the outline unfolds too", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `first ${stamp}`);
  await branchWith(page, 0, "keep me");
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  for (let i = 2; i <= 4; i++) await ask(page, `next${i} ${stamp}`);
  const line = folded(page).first();
  await expect(line.locator(".fold-chip")).toHaveText(/Branch: Fake: keep me/);
  await line.locator(".fold-chip").click();
  await expect(branch(page)).toBeVisible();
  await expect(folded(page)).toHaveCount(1); // question 1 unfolded, beside its branch
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  await page.getByRole("button", { name: "Fold older" }).click();
  await expect(folded(page)).toHaveCount(2);
  await page.getByRole("list", { name: "Chat outline" }).getByRole("button", { name: `next2 ${stamp}` }).click();
  await expect(folded(page)).toHaveCount(1);
  await expect(page.getByRole("main").getByRole("heading", { name: `next2 ${stamp}` })).toBeInViewport();
});

test("1b: inside a long answer the question stays in view, and takes you back to its start", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 520 });
  await newChat(page);
  await ask(page, `long one [sections] [long-code] ${Date.now()}`);
  const box = page.getByRole("main").locator(".msgs").first();
  await box.evaluate((el) => {
    const answer = el.querySelector("article.msg.assistant")!;
    el.scrollTop += answer.getBoundingClientRect().top - el.getBoundingClientRect().top + 60;
    el.dispatchEvent(new Event("scroll"));
  });
  const bar = page.locator(".q-sticky-bar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".num")).toHaveText("1");
  await expect(bar.locator(".text")).toContainText("long one");
  await bar.click();
  await expect(page.getByRole("main").getByRole("heading", { level: 2 }).first()).toBeInViewport();
});

test("A, 2b: two branches on the same words share one twig and one peek; Ask another; tabs switch in the card", async ({ page }) => {
  await newChat(page);
  await ask(page, `share ${Date.now()}`);
  await branchWith(page, 0, "one");
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  await branchWith(page, 0, "two");
  await branch(page).getByRole("button", { name: "Close branch" }).click();
  const twig = page.locator(".twig");
  await expect(twig).toHaveCount(1);
  await expect(twig.locator(".leaf")).toHaveCount(2);
  await twig.hover(); // hovering opens the peek after a moment
  const peek = page.getByRole("dialog", { name: "Branches from “Fake”" });
  await expect(peek.locator(".peek-name")).toHaveText(["Fake: one", "Fake: two"]);
  await expect(peek.locator(".peek-ans")).toHaveCount(2);
  await page.mouse.move(5, 5);
  await expect(peek).toHaveCount(0); // and closes when you move away
  // Clicking words with two branches shows the peek, so you can choose.
  const words = (await page.getByRole("main").getByRole("article", { name: "Answer" }).first().locator("[data-highlightable]").boundingBox())!;
  await page.mouse.click(words.x + 8, words.y + 12);
  await expect(peek).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  await twig.click();
  await peek.locator(".peek-open").first().click();
  const tabs = branch(page).getByRole("navigation", { name: "Branches from these words" });
  await expect(tabs.getByRole("button")).toHaveText(["Fake: one", "Fake: two", "+ Ask another"]);
  await tabs.getByRole("button", { name: "Fake: two" }).click();
  await expect(branch(page).getByRole("heading", { level: 2 })).toHaveText("Fake: two");
  await tabs.getByRole("button", { name: "+ Ask another" }).click();
  await expect(branch(page).getByRole("figure").locator("blockquote")).toHaveText("Fake");
  await branch(page).getByRole("textbox", { name: "Your question about the highlight" }).fill("three");
  await branch(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(tabs.getByRole("button")).toHaveText(["Fake: one", "Fake: two", "Fake: three", "+ Ask another"]);
});

test("Part 1: any question can be folded by hand, the latest too; it stays folded after a reload", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `hand one ${stamp}`);
  await ask(page, `hand two ${stamp}`);
  await expect(folded(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Fold question 2" }).click();
  await expect(folded(page)).toHaveCount(1);
  await expect(folded(page).locator(".q-text")).toHaveText(`hand two ${stamp}`);
  await page.reload();
  await expect(folded(page)).toHaveCount(1);
  await folded(page).getByRole("button").first().click();
  await expect(folded(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Fold question 1" }).click();
  await expect(folded(page).locator(".q-text")).toHaveText(`hand one ${stamp}`);
});
