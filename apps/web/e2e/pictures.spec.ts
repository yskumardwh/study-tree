import { expect, test, type Page } from "@playwright/test";

// Pictures, colour by meaning and icons (12 Dec). Fake hooks: [pic-steps] … [pic-compare], [bad-picture], [colour-diagram].

async function ask(page: Page, hooks: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  const question = `show ${hooks} ${Date.now()}`;
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
  // Wait until the answer is complete and saved (its tools show), so nothing is still being written.
  await expect(main.getByRole("button", { name: "Check me" }).last()).toBeVisible({ timeout: 15_000 });
  return main;
}

test("each picture shape is drawn with its title, parts and icons; one it can't read shows as text", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const main = await ask(page, "[pic-steps] [pic-cycle] [pic-layers] [pic-hub] [pic-compare] [bad-picture]");
  await expect(main.locator("figure.pic")).toHaveCount(5);
  for (const [shape, title, parts] of [
    ["steps", "How a container test runs", 4],
    ["cycle", "The test-fix loop", 4],
    ["layers", "The testing pyramid", 3],
    ["hub", "What a CI pipeline needs", 5],
    ["compare", "Manual vs automated testing", 4],
  ] as const) {
    const fig = main.locator(`figure.pic--${shape}`);
    await expect(fig.locator(".pic-title")).toHaveText(title);
    await expect(fig.locator(".pic-part")).toHaveCount(parts);
    await expect(fig.locator(".pic-icon svg")).toHaveCount(parts);
  }
  // Steps sit side by side on a wide screen.
  const tops = await main.locator("figure.pic--steps .pic-part").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  // The unreadable one is plain text.
  await expect(main.getByText("layout: spiral")).toBeVisible();
});

test("on a phone, steps stack and a cycle becomes a list that says it repeats", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const main = await ask(page, "[pic-steps] [pic-cycle]");
  await page.setViewportSize({ width: 390, height: 900 });
  const lefts = await main.locator("figure.pic--steps .pic-part").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1);
  const after = await main.locator("figure.pic--cycle .pic-ring").evaluate((el) => getComputedStyle(el, "::after").content);
  expect(after).toContain("back to the start");
  const scrolls = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(scrolls).toBe(false);
});

test("picture words are normal answer text for highlights; the icons are skipped", async ({ page }) => {
  const main = await ask(page, "[pic-layers]");
  const fig = main.locator("figure.pic--layers");
  await expect(fig.locator(".pic-icon").first()).toHaveAttribute("data-no-anchor", "");
  const insideAnswer = await fig.evaluate((f) => !!f.closest("[data-highlightable]") && !f.closest("[data-no-anchor]"));
  expect(insideAnswer).toBe(true);
});

test("a flowchart's boxes get colours by meaning, a key names them, and icons are drawn, in both looks", async ({ page }) => {
  const main = await ask(page, "[colour-diagram]");
  const svg = main.locator(".diagram-svg > svg");
  await expect(svg).toBeVisible({ timeout: 15_000 });
  await expect(main.getByRole("list", { name: "Colour key" }).getByRole("listitem")).toHaveText(["Start", "Step", "Check", "Problem", "Result"]);
  const problemFill = () => svg.evaluate((s) => s.innerHTML.toLowerCase().includes("#fbe8e4"));
  for (const look of ["sketch", "clean"]) {
    await expect.poll(problemFill, { timeout: 15_000 }).toBe(true);
    await expect.poll(() => svg.evaluate((s) => s.querySelectorAll("svg svg, .icon-shape svg, g svg").length), { timeout: 15_000 }).toBeGreaterThan(0);
    if (look === "sketch") await main.getByRole("button", { name: "Clean look" }).click();
  }
  await page.evaluate(() => localStorage.removeItem("study-tree:diagram-look"));
});
