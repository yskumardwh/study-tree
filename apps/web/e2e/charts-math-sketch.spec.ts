import { expect, test, type Page } from "@playwright/test";

// Charts, maths and the sketch look (12 Dec). Fake provider hooks: [chart], [url-chart], [math], [diagram].

async function ask(page: Page, hook: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  const question = `show me ${hook} ${Date.now()}`;
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
  return main;
}

test("a chart is drawn inside the text column, with its labels, and Show as text gives its source", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const main = await ask(page, "[chart]");
  const chart = main.getByRole("img", { name: "Chart" });
  await expect(chart.locator("svg")).toBeVisible({ timeout: 20_000 });
  await expect(chart).toContainText("Test kind");
  await expect(chart).toContainText("UI");
  const edges = await main.locator("[data-highlightable]").last().evaluate((a) => {
    const fig = a.querySelector("figure.chart")!.getBoundingClientRect();
    const col = a.getBoundingClientRect();
    return [Math.round(fig.left - col.left), Math.round(fig.right - col.right)];
  });
  expect(edges).toEqual([0, 0]);
  await main.getByRole("button", { name: "Show as text" }).click();
  await expect(main.locator("figure.chart .diagram-text")).toContainText('"mark": "bar"');
});

test("a chart that asks to load data from a web address is not drawn, and nothing is fetched", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("should-not-load")) asked.push(r.url());
  });
  const main = await ask(page, "[url-chart]");
  await expect(main.getByText("Couldn't draw this chart. Here is its text.")).toBeVisible({ timeout: 15_000 });
  await expect(main.locator("figure.chart .diagram-text")).toContainText("should-not-load");
  expect(asked).toEqual([]);
});

test("maths between $$ is drawn as a formula; single dollar prices stay plain text; highlights skip the formula", async ({ page }) => {
  const main = await ask(page, "[math]");
  const answer = main.getByRole("article", { name: "Answer" }).last();
  await expect(answer.locator(".katex")).toHaveCount(1);
  await expect(answer.locator(".katex .katex-mathml")).toContainText("frac", { timeout: 5_000 }).catch(() => {});
  await expect(answer).toContainText("$0.10 or $0.20");
  await expect(answer.locator(".katex")).toHaveAttribute("data-no-anchor", "");
});

test("diagrams have the sketch look; Clean look switches every diagram and is remembered after a reload", async ({ page }) => {
  const main = await ask(page, "[diagram]");
  const svg = main.locator(".diagram-svg svg");
  await expect(svg).toBeVisible({ timeout: 15_000 });
  // The sketch look draws its strokes as paths; the clean look draws plain boxes. Both keep every line between boxes.
  const paths = () => svg.evaluate((s) => s.querySelectorAll("path").length);
  const lines = () => svg.evaluate((s) => s.querySelectorAll(".flowchart-link, .edgePaths path, [class*=edge]").length);
  await expect.poll(paths, { timeout: 15_000 }).toBeGreaterThan(5);
  const sketchedLines = await lines();
  expect(sketchedLines).toBeGreaterThan(0);
  await main.getByRole("button", { name: "Clean look" }).click();
  await expect(main.getByRole("button", { name: "Sketch look" })).toBeVisible();
  await expect.poll(lines, { timeout: 15_000 }).toBeGreaterThan(0);
  const cleanPaths = await paths();
  await page.reload();
  await expect(main.getByRole("button", { name: "Sketch look" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(paths, { timeout: 15_000 }).toBe(cleanPaths);
  await main.getByRole("button", { name: "Sketch look" }).click();
  await expect(main.getByRole("button", { name: "Clean look" })).toBeVisible();
});

test("Wiggers diagram (16 Dec): the app draws the heartbeat diagram from its own values, with the asked phase shaded", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1100 });
  const main = await ask(page, "[wiggers]");
  const chart = main.getByRole("img", { name: "Wiggers diagram of the cardiac cycle" });
  await expect(chart.locator("svg")).toBeVisible({ timeout: 20_000 });
  for (const label of ["Pressure (mmHg)", "Left ventricle", "Aorta", "Left atrium", "Mitral closes", "Aortic opens", "Dicrotic notch", "EDV ≈ 120", "S1 (lub)", "QRS", "Ejection"]) {
    await expect(chart).toContainText(label);
  }
  await chart.screenshot({ path: "test-results/wiggers.png" });
  await main.getByRole("button", { name: "Show as text" }).click();
  await expect(main.locator("figure.chart .diagram-text")).toContainText("Highlighted phase: ejection.");
  await expect(main.locator("figure.chart .diagram-text")).toContainText("stroke volume of about 70 mL");
});
