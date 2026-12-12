import { expect, test, type Page } from "@playwright/test";

// Diagram retry (12 Dec): the dev server can miss a file when the machine is busy. The app tries again;
// when it still can't load the diagram tool, it says so and offers Try again. Fake provider: "[diagram]" adds a flowchart.

async function askForDiagram(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  const question = `show the flow [diagram] ${Date.now()}`;
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
  return main;
}

test("a flowchart part that fails to load once is tried again, and the diagram is drawn", async ({ page }) => {
  let failed = 0;
  await page.route(/flowDiagram-[^/]*\.js/, (route) => {
    if (failed === 0) {
      failed++;
      return route.abort();
    }
    return route.continue();
  });
  const main = await askForDiagram(page);
  await expect(main.getByRole("img", { name: "Diagram" })).toBeVisible({ timeout: 15_000 });
  expect(failed).toBe(1);
  await expect(main.getByText("Couldn't load the diagram tool.")).toHaveCount(0);
});

test("when it never loads: a clear message and Try again, which draws it once loading works", async ({ page }) => {
  let blocked = true;
  await page.route(/flowDiagram-[^/]*\.js/, (route) => (blocked ? route.abort() : route.continue()));
  const main = await askForDiagram(page);
  await expect(main.getByText("Couldn't load the diagram tool.")).toBeVisible({ timeout: 15_000 });
  await expect(main.getByText("Couldn't draw this diagram.")).toHaveCount(0);
  await expect(main.locator(".diagram-text")).toContainText("flowchart LR");
  blocked = false;
  await main.getByRole("button", { name: "Try again" }).click();
  await expect(main.getByRole("img", { name: "Diagram" })).toBeVisible({ timeout: 15_000 });
});

test("a seven-box left-to-right flowchart is drawn top to bottom on a laptop, so its words stay readable", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  const question = `the pipeline [wide-diagram] ${Date.now()}`;
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  const svg = main.locator(".diagram-svg svg");
  await expect.poll(async () => svg.evaluate((s: SVGSVGElement) => s.viewBox.baseVal.height > s.viewBox.baseVal.width), { timeout: 15_000 }).toBe(true);
  // The words on screen are 12 px or more.
  const px = await svg.evaluate((s: SVGSVGElement) => {
    const label = s.querySelector(".nodeLabel, text")!;
    return parseFloat(getComputedStyle(label).fontSize) * Math.min(1, s.getBoundingClientRect().width / s.viewBox.baseVal.width);
  });
  expect(px).toBeGreaterThanOrEqual(12);
  // It lines up with the text column: same left and right edges as the paragraph above it.
  const edges = await main.locator("[data-highlightable]").last().evaluate((a) => {
    const fig = a.querySelector("figure.diagram")!.getBoundingClientRect();
    const text = a.querySelector("p")!.getBoundingClientRect();
    return [Math.round(fig.left - text.left), Math.round(fig.right - text.right)];
  });
  expect(edges).toEqual([0, 0]);
  // Show as text keeps what Claude wrote.
  await main.getByRole("button", { name: "Show as text" }).click();
  await expect(main.locator(".diagram-text")).toContainText("flowchart LR");
});

async function ask(page: Page, hook: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(`show me ${hook} ${Date.now()}`);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.locator(".diagram-svg svg")).toBeVisible({ timeout: 15_000 });
  return main;
}

test("on a wide screen a diagram wider than the column stays inside the text column", async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 1100 });
  const main = await ask(page, "[five-diagram]");
  const edges = await main.locator("[data-highlightable]").last().evaluate((a) => {
    const fig = a.querySelector("figure.diagram")!.getBoundingClientRect();
    const col = a.getBoundingClientRect();
    return [Math.round(fig.left - col.left), Math.round(fig.right - col.right)];
  });
  expect(edges).toEqual([0, 0]);
  await expect(main.locator("figure.diagram.bleed")).toHaveCount(0);
});

test("a sequence diagram shows names without quote marks, and each name once", async ({ page }) => {
  const main = await ask(page, "[seq-diagram]");
  const words = await main.locator(".diagram-svg svg").evaluate((s) => [...s.querySelectorAll("text")].map((t) => t.textContent ?? ""));
  expect(words.join(" ")).not.toContain('"');
  expect(words.filter((w) => w.trim() === "Docker")).toHaveLength(1);
  // Show as text keeps what Claude wrote.
  await main.getByRole("button", { name: "Show as text" }).click();
  await expect(main.locator(".diagram-text")).toContainText('"Docker"');
});
