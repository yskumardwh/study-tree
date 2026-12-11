import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

// 11 Dec, idea E: a chat (or a Revision topic) as study cards: carousel, Copy as Markdown, Download, Print / PDF.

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
  await expect(panel.getByRole("region", { name: "What I learned" }).getByRole("listitem")).toHaveCount(3);
  await panel.getByRole("button", { name: "Close branch" }).click();
}

const cards = (page: Page) => page.getByRole("dialog", { name: "Study cards" });
const current = (page: Page) => cards(page).locator('.sc-card[data-d="0"]');

test("E: a chat as study cards: move, jump, Esc; small talk left out; branch after its question", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `cards one [diagram] ${stamp}`);
  await branchWithPoints(page, `why so? [topic:Cards${stamp}]`); // before more questions fold the first answer
  await ask(page, "hi");
  await ask(page, `cards two ${stamp}`);
  const title = await page.getByRole("heading", { level: 1 }).textContent();

  await page.getByRole("button", { name: "Study cards" }).click();
  await expect(cards(page)).toBeVisible();
  // cover, question 1, its branch, question 3 ("hi" is left out), What I learned
  await expect(cards(page).locator(".sc-count")).toHaveText("1 / 5");
  await expect(current(page).getByRole("heading")).toHaveText(title!);
  await expect(current(page)).toContainText("3 questions · 1 branch");

  await page.keyboard.press("ArrowRight");
  await expect(cards(page).locator(".sc-count")).toHaveText("2 / 5");
  await expect(current(page)).toContainText("Question 1");
  await expect(current(page)).toContainText("1 branch from this answer");
  await expect(current(page).locator(".diagram-svg svg")).toBeVisible();

  await cards(page).getByRole("button", { name: "Next card" }).click();
  await expect(current(page)).toHaveClass(/sc-branch/);
  await expect(current(page)).toContainText("Branch from question 1");
  await expect(current(page)).toContainText("This branch had 2 messages.");
  await expect(current(page)).toContainText("Key points you made");
  await expect(current(page)).toContainText(`Cards${stamp}`);

  await page.keyboard.press("ArrowRight");
  await expect(current(page)).toContainText("Question 3");
  await expect(current(page).getByRole("heading")).toHaveText(`cards two ${stamp}`);
  await current(page).getByText("Full answer").click();
  await expect(current(page).locator(".sc-answer")).toContainText(`Fake answer to: cards two ${stamp}`);

  await page.keyboard.press("End");
  await expect(current(page).getByRole("heading")).toHaveText("What I learned");
  await expect(current(page).getByRole("listitem")).toHaveText(["This branch had 2 messages.", "It started from: Fake", "Fake point three."]);

  // A side card, or the tree, jumps.
  await cards(page).locator('.sc-card[data-d="-1"]').click();
  await expect(cards(page).locator(".sc-count")).toHaveText("4 / 5");
  await cards(page).getByRole("button", { name: /^Card 1:/ }).click();
  await expect(cards(page).locator(".sc-count")).toHaveText("1 / 5");

  await page.keyboard.press("Escape");
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Branch" })).toHaveCount(0);
});

test("E: Copy as Markdown, Download (works offline), Print one card per page", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `notes [diagram] ${stamp}`);
  await branchWithPoints(page, `tell me more ${stamp}`);
  await page.getByRole("button", { name: "Study cards" }).click();
  await expect(cards(page).locator(".sc-count")).toHaveText("1 / 4");

  await cards(page).getByRole("button", { name: "Copy as Markdown" }).click();
  await expect(cards(page).getByRole("status")).toContainText("Copied as Markdown");
  const md = await page.evaluate(() => navigator.clipboard.readText());
  expect(md).toMatch(/^# /);
  expect(md).toContain(`## 1. notes [diagram] ${stamp}`);
  expect(md).toContain(`### Branch: `);
  expect(md).toContain("- This branch had 2 messages.");
  expect(md).toContain("```mermaid");
  expect(md).toContain("## What I learned");

  // Let the diagram draw, then download.
  await page.keyboard.press("ArrowRight");
  await expect(current(page).locator(".diagram-svg svg")).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    cards(page).getByRole("button", { name: "Download (works offline)" }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/-cards\.html$/);
  const path = test.info().outputPath("cards.html");
  await file.saveAs(path);
  const html = await readFile(path, "utf8");
  expect(html).toContain("<!DOCTYPE html>");
  expect(html).not.toMatch(/(src|href)="https?:/); // nothing to fetch: it works offline
  expect(html).not.toContain("See bigger"); // app-only buttons are left out

  // The file works on its own: no server, keys move, the diagram is there.
  const offline = await context.newPage();
  const asked: string[] = [];
  offline.on("request", (r) => { if (!r.url().startsWith("file:")) asked.push(r.url()); });
  await offline.goto(pathToFileURL(path).href);
  await expect(offline.locator(".sc-count")).toHaveText("1 / 4");
  await offline.keyboard.press("ArrowRight");
  await expect(offline.locator(".sc-count")).toHaveText("2 / 4");
  await expect(offline.locator('.sc-card[data-d="0"] .diagram-svg svg')).toBeVisible();
  const n3 = offline.getByRole("button", { name: /^Card 3:/ });
  await n3.click();
  await expect(offline.locator(".sc-count")).toHaveText("3 / 4");
  expect(asked).toEqual([]);
  await offline.close();

  // Print (and Save as PDF): the chat is hidden and every card is shown, one after another.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeHidden();
  await expect(cards(page).locator(".sc-card")).toHaveCount(4);
  for (const c of await cards(page).locator(".sc-card").all()) await expect(c).toBeVisible();
  await expect(cards(page).getByRole("toolbar")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator("#root")).toBeVisible();
});

test("E: a Revision topic as study cards", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `topic deck ${stamp}`);
  await branchWithPoints(page, `what is it? [topic:Deck${stamp}]`);
  await page.getByRole("button", { name: /^Revision/ }).first().click();
  const group = page.getByRole("region", { name: `Deck${stamp}` });
  await group.getByRole("button", { name: "Study cards" }).click();
  await expect(current(page).getByRole("heading")).toHaveText(`Deck${stamp}`);
  await expect(current(page)).toContainText("1 branch from 1 chat");
  await page.keyboard.press("ArrowRight");
  await expect(current(page)).toContainText("Branch in");
  await expect(current(page)).toContainText("This branch had 2 messages.");
  await cards(page).getByRole("button", { name: "Close" }).click();
  await expect(cards(page)).toHaveCount(0);
});

test("E: on a phone, swipe moves and the arrows are hidden", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const stamp = Date.now();
  await ask(page, `phone cards ${stamp}`);
  await ask(page, `phone again ${stamp}`);
  await page.getByRole("button", { name: "Study cards" }).click();
  await expect(cards(page).locator(".sc-count")).toHaveText("1 / 4");
  await expect(cards(page).getByRole("button", { name: "Next card" })).toBeHidden();
  const box = (await cards(page).locator(".sc-stage").boundingBox())!;
  await cards(page).locator(".sc-stage").evaluate((el, b) => {
    const t = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: b.y + 200 });
    el.dispatchEvent(new TouchEvent("touchstart", { touches: [t(b.x + 300)], changedTouches: [t(b.x + 300)], bubbles: true }));
    el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [t(b.x + 60)], bubbles: true }));
  }, box);
  await expect(cards(page).locator(".sc-count")).toHaveText("2 / 4");
  // The card slides in, then fits the screen.
  await expect.poll(async () => {
    const b = await current(page).boundingBox();
    return b !== null && b.x >= 0 && b.x + b.width <= 390;
  }).toBe(true);
  await context.close();
});
