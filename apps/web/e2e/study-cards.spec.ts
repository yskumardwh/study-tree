import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

// 11 Dec, idea E and v2 (study mode): a chat or a Revision topic as study cards; Save: Copy as Markdown, Download, Print / PDF.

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

/** A branch on the first answer, with key points made. */
async function branchWithPoints(page: Page, question: string) {
  await page.getByRole("main").getByRole("article", { name: "Answer" }).first().locator("[data-highlightable]")
    .evaluate((el) => {
      const n = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange();
      range.setStart(n, 0);
      range.setEnd(n, 4);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("article", { name: "Answer" }).last()).toContainText(question);
  await panel.getByRole("button", { name: "What I learned" }).click();
  await expect(panel.getByRole("region", { name: "What I learned" }).getByRole("list", { name: "Key points" }).getByRole("listitem")).toHaveCount(3);
  await panel.getByRole("button", { name: "Close branch" }).click();
}


const cards = (page: Page) => page.getByRole("dialog", { name: "Study cards" });
/** The card on screen (study mode shows one at a time). */
const current = (page: Page) => cards(page).locator(".sc-solo .sc-card");
const count = (page: Page) => cards(page).locator(".sc-count");

test("v2 study mode: question first, show the answer, mark it, end screen, go over the missed ones", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `cards one [diagram] ${stamp}`);
  await branchWithPoints(page, `why so? [topic:Cards${stamp}]`); // before more questions fold the first answer
  await ask(page, "hi");
  await ask(page, `cards two ${stamp}`);
  const title = await page.getByRole("heading", { level: 1 }).textContent();

  await page.getByRole("button", { name: "Study cards" }).click();
  // Cover: question 1, its branch, question 3 ("hi" is left out), What I learned.
  await expect(count(page)).toHaveText("4 cards");
  await expect(current(page).getByRole("heading")).toHaveText(title!);
  await expect(current(page)).toContainText("3 questions · 1 branch");
  await expect(current(page)).toContainText("4 cards, about 2 minutes");

  await page.keyboard.press("Space"); // Start
  await expect(count(page)).toHaveText("1 / 4");
  await expect(current(page)).toContainText("Question 1");
  await expect(current(page)).toContainText("Say the answer in your head");
  await expect(current(page).locator(".sc-back")).toHaveCount(0);
  await page.keyboard.press("Space"); // Show the answer
  await expect(current(page).locator(".diagram-svg svg")).toBeVisible();
  await expect(current(page)).toContainText("1 branch from this answer");
  await page.keyboard.press("2"); // Knew it

  await expect(count(page)).toHaveText("2 / 4");
  await expect(current(page)).toHaveClass(/sc-branch/);
  await expect(current(page)).toContainText("Branch from question 1");
  await expect(current(page)).toContainText("From “");
  await cards(page).getByRole("button", { name: /Show the answer/ }).click();
  await expect(current(page)).toContainText("This branch had 2 messages.");
  await cards(page).getByRole("button", { name: /Not yet/ }).click();

  await expect(current(page).getByRole("heading")).toHaveText(`cards two ${stamp}`);
  await current(page).click(); // a click on the card shows the answer too
  await current(page).getByText("Full answer").click();
  await expect(current(page).locator(".sc-answer")).toContainText(`Fake answer to: cards two ${stamp}`);
  await cards(page).getByRole("button", { name: /Knew it/ }).click();

  // The last card sums up: always open, not marked.
  await expect(current(page).getByRole("heading")).toHaveText("What I learned");
  await expect(current(page).getByRole("listitem")).toHaveText(["This branch had 2 messages.", "It started from: Fake", "Fake point three."]);
  await cards(page).getByRole("button", { name: "See how you did" }).click();

  await expect(count(page)).toHaveText("Done");
  await expect(current(page)).toContainText("You knew 2 of 3");
  await expect(current(page).getByRole("listitem")).toHaveText([/^Fake: why so\?/]);
  // The tree: green, orange, green.
  await expect(cards(page).locator(".sc-node.knew")).toHaveCount(2);
  await expect(cards(page).locator(".sc-node.notyet")).toHaveCount(1);

  // Only the missed one again; knowing a branch counts as revised.
  await cards(page).getByRole("button", { name: "Go over the 1 I missed" }).click();
  await expect(count(page)).toHaveText("1 / 1");
  await expect(current(page)).toHaveClass(/sc-branch/);
  await page.keyboard.press("Space");
  const revised = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/revised"));
  await page.keyboard.press("2");
  await revised;
  await expect(current(page)).toContainText("You knew 1 of 1");
  await expect(cards(page).getByRole("button", { name: /I missed/ })).toHaveCount(0);

  // The tree jumps; Esc closes the cards and nothing else.
  await cards(page).getByRole("button", { name: /^Card 1:/ }).click();
  await expect(count(page)).toHaveText("4 cards");
  await page.keyboard.press("Escape");
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Branch" })).toHaveCount(0);
});

test("v2: remembers where you stopped; Show answers reads straight through", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `remember one ${stamp}`);
  await ask(page, `remember two ${stamp}`);
  await page.getByRole("button", { name: "Study cards" }).click();
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await page.keyboard.press("1");
  await expect(count(page)).toHaveText("2 / 3");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Study cards" }).click();
  await expect(current(page)).toContainText("Last time you stopped at card 2.");
  await expect(cards(page).locator(".sc-node.notyet")).toHaveCount(1); // your mark is kept
  await cards(page).getByRole("button", { name: "Carry on from card 2" }).click();
  await expect(current(page).getByRole("heading")).toHaveText(`remember two ${stamp}`);

  await cards(page).getByText("Show answers").click();
  await expect(current(page)).toContainText(`Fake answer to: remember two ${stamp}`);
  await expect(cards(page).getByRole("button", { name: /Knew it/ })).toHaveCount(0);
  await cards(page).getByRole("button", { name: "Next card" }).click();
  await expect(current(page).getByRole("heading")).toHaveText("What I learned");
});

test("v2: the Save menu: Copy as Markdown, Download (works offline), Print one card per page", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `notes [diagram] ${stamp}`);
  await branchWithPoints(page, `tell me more ${stamp}`);
  await page.getByRole("button", { name: "Study cards" }).click();
  await expect(count(page)).toHaveText("3 cards");

  const save = cards(page).getByRole("button", { name: /^Save/ });
  await save.click();
  await expect(cards(page).getByRole("menuitem")).toHaveText([/^Copy as Markdown/, /^Download/, /^Print/, /^Save as PDF/]);
  await page.keyboard.press("Escape"); // closes the menu, not the cards
  await expect(cards(page).getByRole("menu")).toHaveCount(0);
  await expect(cards(page)).toBeVisible();

  await save.click();
  await cards(page).getByRole("menuitem", { name: /Copy as Markdown/ }).click();
  await expect(cards(page).getByRole("status")).toContainText("Copied as Markdown");
  const md = await page.evaluate(() => navigator.clipboard.readText());
  expect(md).toMatch(/^# /);
  expect(md).toContain(`## 1. notes [diagram] ${stamp}`);
  expect(md).toContain("### Branch: ");
  expect(md).toContain("- This branch had 2 messages.");
  expect(md).toContain("```mermaid");
  expect(md).toContain("## What I learned");

  // Let the diagram draw (in the hidden reel too), then download.
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await expect(current(page).locator(".diagram-svg svg")).toBeVisible();
  await save.click();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    cards(page).getByRole("menuitem", { name: /Download/ }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/-cards\.html$/);
  const path = test.info().outputPath("cards.html");
  await file.saveAs(path);
  const html = await readFile(path, "utf8");
  expect(html).toContain("<!DOCTYPE html>");
  expect(html).not.toMatch(/(src|href)="https?:/); // nothing to fetch: it works offline
  expect(html).not.toContain("See bigger"); // app-only buttons are left out
  expect(html).not.toContain("Say the answer in your head"); // the file shows answers

  // The file works on its own: no server, keys move, the diagram is there.
  const offline = await context.newPage();
  const asked: string[] = [];
  offline.on("request", (r) => { if (!r.url().startsWith("file:")) asked.push(r.url()); });
  await offline.goto(pathToFileURL(path).href);
  await expect(offline.locator(".sc-count")).toHaveText("1 / 4");
  await offline.keyboard.press("ArrowRight");
  await expect(offline.locator(".sc-count")).toHaveText("2 / 4");
  await expect(offline.locator('.sc-card[data-d="0"] .diagram-svg svg')).toBeVisible();
  await offline.getByRole("button", { name: /^Card 3:/ }).click();
  await expect(offline.locator(".sc-count")).toHaveText("3 / 4");
  expect(asked).toEqual([]);
  await offline.close();

  // Print (and Save as PDF): the chat and the study view are hidden; every card is shown with its answer.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeHidden();
  await expect(cards(page).locator(".sc-solo")).toBeHidden();
  const printed = cards(page).locator(".sc-reel .sc-card");
  await expect(printed).toHaveCount(4);
  for (const c of await printed.all()) await expect(c).toBeVisible();
  await expect(printed.nth(2)).toContainText("This branch had 2 messages.");
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator("#root")).toBeVisible();
  await expect(cards(page).locator(".sc-reel")).toBeHidden();
});

test("v2: a Revision topic as study cards", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `topic deck ${stamp}`);
  await branchWithPoints(page, `what is it? [topic:Deck${stamp}]`);
  await page.getByRole("button", { name: /^Revision/ }).first().click();
  const group = page.getByRole("region", { name: `Deck${stamp}` });
  await group.getByRole("button", { name: "Study cards" }).click();
  await expect(current(page).getByRole("heading")).toHaveText(`Deck${stamp}`);
  await expect(current(page)).toContainText("1 branch from 1 chat");
  await cards(page).getByRole("button", { name: "Start" }).click();
  await expect(current(page)).toContainText("Branch in");
  await page.keyboard.press("Space");
  await expect(current(page)).toContainText("This branch had 2 messages.");
  await cards(page).getByRole("button", { name: "Close" }).click();
  await expect(cards(page)).toHaveCount(0);
});

test("v2: on a phone, tappable dots in place of the tree, and swipe moves", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const stamp = Date.now();
  await ask(page, `phone cards ${stamp}`);
  await ask(page, `phone again ${stamp}`);
  // Main page fix 1: on a phone, Study cards is in the "⋯" menu.
  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("menuitem", { name: "Study cards" }).click();
  await expect(count(page)).toHaveText("3 cards");
  await expect(cards(page).locator(".sc-tree")).toBeHidden();
  const dots = cards(page).getByRole("group", { name: "Cards" }).getByRole("button");
  await expect(dots).toHaveCount(3);
  expect((await dots.first().boundingBox())!.width).toBeGreaterThanOrEqual(22);

  await cards(page).getByRole("button", { name: "Start" }).click();
  await expect(count(page)).toHaveText("1 / 3");
  const solo = cards(page).locator(".sc-solo");
  const box = (await solo.boundingBox())!;
  await solo.evaluate((el, b) => {
    const t = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: b.y + 100 });
    el.dispatchEvent(new TouchEvent("touchstart", { touches: [t(b.x + 300)], changedTouches: [t(b.x + 300)], bubbles: true }));
    el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [t(b.x + 60)], bubbles: true }));
  }, box);
  await expect(count(page)).toHaveText("2 / 3");
  await cards(page).getByRole("button", { name: /Show the answer/ }).click();
  for (const name of [/Not yet/, /Knew it/]) {
    const b = (await cards(page).getByRole("button", { name }).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(390);
  }
  const card = (await current(page).boundingBox())!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(390);
  await context.close();
});
