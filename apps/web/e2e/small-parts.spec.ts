import { expect, test, type Page } from "@playwright/test";

// Small parts (12 Dec): one look for small things; Check yourself and Key idea in colour; tools on every answer; Save as PDF.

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

test("top bar: one button height; persona says AI; the cost pill has an icon and the app's tooltip", async ({ page }) => {
  await newChat(page);
  await ask(page, "What is a test pyramid?");
  const tools = page.locator(".head-tools");
  const heights = await tools.locator(".text-size, .cards-btn, .more-btn, .view-toggle").evaluateAll((els) =>
    els.map((el) => Math.round(el.getBoundingClientRect().height)));
  expect(heights.length).toBe(4);
  expect(heights).toEqual([32, 32, 32, 32]);

  const persona = page.locator(".head-persona");
  await expect(persona.locator(".ai-tag")).toHaveText("AI");
  await expect(persona).toHaveAttribute("data-tip", /AI persona/);
  await expect(page.locator(".head-cost svg")).toHaveCount(1);

  // The app's own tip: shows after the pause, not the browser's title box.
  await expect(persona).not.toHaveAttribute("title", /.*/);
  await persona.hover();
  await expect.poll(() => persona.evaluate((el) => getComputedStyle(el, "::after").opacity)).toBe("1");
});

test("older answers keep their tools and cost; Save as PDF prints only that answer", async ({ page }) => {
  await newChat(page);
  await ask(page, "First question");
  await ask(page, "Second question");
  const first = page.getByRole("main").getByRole("article", { name: "Answer" }).first();
  const older = first.locator(".a-tools.older");
  await page.mouse.move(5, 5);
  await expect(older).toBeVisible();
  await expect(older.getByRole("button", { name: "Copy answer" })).toBeVisible();
  await expect(older.locator(".a-cost svg")).toHaveCount(1);

  // Print: catch the print call, check what the print page holds.
  await page.evaluate(() => {
    (window as unknown as { printed: string | null }).printed = null;
    window.print = () => {
      const root = document.getElementById("print-root");
      (window as unknown as { printed: string | null }).printed = root ? root.innerText : "";
    };
  });
  await older.getByRole("button", { name: "Save as PDF" }).click();
  const printed = await page.evaluate(() => (window as unknown as { printed: string | null }).printed);
  expect(printed).toContain("First question");
  expect(printed).toContain("Fake answer to: First question");
  expect(printed).not.toContain("Second question");
  expect(printed).not.toContain("Copy answer");
  expect(printed).toContain("Study tree");
});

test("Check yourself: a coloured band and four letter colours; Key idea is green; right and wrong still show", async ({ page }) => {
  await newChat(page);
  await ask(page, "Teach me [blocks]");
  const key = page.locator(".tb-keyidea").first();
  await expect(key).toBeVisible();
  await expect(key).toHaveCSS("background-color", "rgb(238, 246, 230)");

  await ask(page, "Quiz me [check]");
  const check = page.locator(".tb-check").last();
  await expect(check.locator(".tb-tag")).toHaveCSS("background-color", "rgb(59, 91, 181)");
  const letters = await check.locator(".tb-opt > b").evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
  expect(new Set(letters).size).toBe(letters.length);

  const opts = check.locator(".tb-opt");
  const count = await opts.count();
  await opts.nth(0).click();
  await expect(check.locator(".tb-opt.right")).toHaveCount(1);
  if (count > 1 && !(await opts.nth(0).evaluate((el) => el.classList.contains("right")))) {
    await expect(opts.nth(0)).toHaveClass(/wrong/);
  }
});
