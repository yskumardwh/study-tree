import { expect, test, type Page } from "@playwright/test";

// 11 Dec (proposal 2026-12-11-study-tree-sidebar-sizes): bigger sidebar text and clearer buttons,
// a resizable left panel, and map cards you can move.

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

const side = (page: Page) => page.locator("aside.side");

test("sizes: nothing in the sidebar under 12px; fold and New chat are real buttons", async ({ page }) => {
  await newChat(page);
  await ask(page, `sizes ${Date.now()}`);
  const smallest = await side(page).evaluate((el) => {
    let min = Infinity;
    for (const n of el.querySelectorAll<HTMLElement>("*")) {
      const hasText = [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent!.trim());
      if (hasText && n.offsetParent !== null) min = Math.min(min, parseFloat(getComputedStyle(n).fontSize));
    }
    return min;
  });
  expect(smallest).toBeGreaterThanOrEqual(12);
  const fold = await page.getByRole("button", { name: "Hide sidebar" }).boundingBox();
  expect(fold!.width).toBeGreaterThanOrEqual(36);
  const newChatBtn = await side(page).locator(".new-chat").boundingBox();
  expect(newChatBtn!.height).toBeGreaterThanOrEqual(40);
});

test("the left panel can be resized, keeps its width, and double-click resets it", async ({ page }) => {
  await newChat(page);
  const edge = page.getByRole("separator", { name: "Resize the sidebar" });
  const width = async () => (await side(page).boundingBox())!.width;
  expect(Math.round(await width())).toBe(300);
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 84, box.y + 300, { steps: 5 });
  await page.mouse.up();
  expect(Math.round(await width())).toBe(380);
  await page.reload();
  await expect(side(page)).toBeVisible();
  expect(Math.round(await width())).toBe(380);
  await edge.focus();
  await page.keyboard.press("End");
  expect(Math.round(await width())).toBe(420); // never wider than 420
  await edge.dblclick();
  expect(Math.round(await width())).toBe(300);
});

test("map: a card can be moved and stays there; a click still opens it; Tidy up puts it back", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `card one ${stamp}`);
  await ask(page, `card two ${stamp}`);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  const map = page.getByRole("region", { name: "Chat map" });
  await map.press("0"); // fit
  const card = map.getByRole("button", { name: `Question 2: card two ${stamp}` });
  const line = map.locator("path.map-line").first();
  const before = (await card.boundingBox())!;
  const lineBefore = await line.getAttribute("d");
  await page.mouse.move(before.x + 40, before.y + 30);
  await page.mouse.down();
  await page.mouse.move(before.x + 240, before.y + 90, { steps: 8 });
  await page.mouse.up();
  const after = (await card.boundingBox())!;
  expect(after.x - before.x).toBeGreaterThan(150);
  expect(await line.getAttribute("d")).not.toBe(lineBefore); // the line follows
  await expect(page.getByRole("button", { name: "Map", exact: true })).toHaveAttribute("aria-pressed", "true"); // the drag did not open it

  await page.reload();
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await map.press("0");
  const kept = (await card.boundingBox())!;
  const first = (await map.getByRole("button", { name: `Question 1: card one ${stamp}` }).boundingBox())!;
  expect(kept.x - first.x).toBeGreaterThan(100); // still moved after a reload

  await page.getByRole("button", { name: "Tidy up" }).click();
  await expect(page.getByRole("button", { name: "Tidy up" })).toBeDisabled();
  expect(Math.abs((await card.boundingBox())!.x - first.x)).toBeLessThan(2);

  await card.click(); // a plain click opens the question in the chat
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute("aria-pressed", "true");
});
