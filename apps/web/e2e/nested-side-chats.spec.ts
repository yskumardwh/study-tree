import { expect, test, type Locator, type Page } from "@playwright/test";

// Nested side chats (12 Dec): side chats inside side chats, up to 5 levels.
// Fake provider: an answer is "Fake answer to: <what the AI was last sent>".

async function chatWithOneAnswer(page: Page, question: string) {
  await page.goto("/");
  if ((page.viewportSize()?.width ?? 1440) < 700) await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
  return main;
}

/** Selects `text` inside the last answer in `scope`, as a learner dragging over it would. */
async function selectIn(scope: Locator, text: string) {
  await scope.getByRole("article", { name: "Answer" }).last().locator("[data-highlightable]").evaluate((el, wanted) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf(wanted) ?? -1;
      if (i >= 0) {
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + wanted.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
    }
    throw new Error(`"${wanted}" is not in the answer`);
  }, text);
}

/** Asks `question` in the open side chat and waits for its answer. */
async function ask(panel: Locator, question: string) {
  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("article", { name: "Answer" }).last()).toContainText(question);
  await expect(panel.getByRole("button", { name: "Stop" })).toBeHidden();
}

/** Makes side chats down to `levels`, each from the words "Fake answer" in the answer above. Questions: "question at level N". */
async function goDeep(page: Page, levels: number) {
  const main = await chatWithOneAnswer(page, `nested ${Date.now()}`);
  const panel = page.getByRole("complementary", { name: "Branch" });
  await selectIn(main, "answer to");
  await page.getByRole("button", { name: "Ask about this" }).click();
  await ask(panel, "question at level 1");
  for (let l = 2; l <= levels; l++) {
    await selectIn(panel, "Fake answer");
    await page.getByRole("button", { name: "Ask about this" }).click();
    await expect(panel.getByText(`Level ${l}`, { exact: true })).toBeVisible();
    await ask(panel, `question at level ${l}`);
  }
  return { main, panel };
}

test("select words in a side chat: a side chat opens inside it, with the path, the quote trail and Back", async ({ page }) => {
  const { main, panel } = await goDeep(page, 1);
  // In a side chat, the words offer Ask about this and the quick questions, but not a note (notes are for the main chat).
  await selectIn(panel, "Fake answer");
  await expect(page.getByRole("button", { name: "Add a note" })).toBeHidden();
  await page.getByRole("button", { name: "Ask about this" }).click();

  await expect(panel.getByText("Level 2", { exact: true })).toBeVisible();
  await expect(panel.getByRole("figure", { name: "You highlighted" }).getByRole("blockquote")).toHaveText("Fake answer");
  const path = panel.getByRole("navigation", { name: "Path" });
  await expect(path).toContainText("Main");
  await expect(path).toContainText("question at level 1");
  // The quote trail shows the words highlighted one level up, pinned in the header (seen without scrolling).
  await expect(panel.getByRole("button", { name: "“answer to”" })).toBeVisible();
  await expect(panel.locator(".branch-head .b-trail")).toContainText("“Fake answer”");
  // The page edge of level 1 is on the left.
  await expect(panel.getByRole("button", { name: "Back to level 1: question at level 1" })).toBeVisible();
  await ask(panel, "question at level 2");
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 2");

  // Back: to level 1, where the words you went deeper from are marked (level 2's colour).
  await panel.getByRole("button", { name: "‹ Back" }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 1");
  await expect(path).toBeHidden();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get("branch-marks-l2")?.size ?? 0)).toBe(1);
  // A leaf chip under the level-1 answer names the side chat made inside it.
  await expect(panel.getByRole("button", { name: "Branch: question at level 2" })).toBeVisible();

  // After a reload: the sidebar tree has level 2 indented under level 1; it opens from there.
  await page.reload();
  const outline = page.getByRole("list", { name: "Chat outline" });
  const inside = outline.getByRole("list", { name: "Side chats inside question at level 1" });
  await inside.getByRole("button", { name: "Branch: question at level 2" }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 2");
  await expect(panel.getByRole("article", { name: "Answer" })).toContainText("question at level 2");

  // A click on the marked words in level 1 opens level 2 again.
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 1");
  const box = await panel.getByRole("article", { name: "Answer" }).last().locator("[data-highlightable]").evaluate((el) => {
    const r = (CSS.highlights.get("branch-marks-l2") as Highlight | undefined)?.values().next().value as Range | undefined;
    if (!r || !el.contains(r.startContainer)) return null;
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x, box!.y);
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 2");

  // Esc goes up one level at a time, then closes.
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 1");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(1);
});

test("5 levels at most: the deepest side chat offers no Ask about this; the map and revision show the nesting", async ({ page }) => {
  test.setTimeout(90_000);
  const { panel } = await goDeep(page, 5);
  await expect(panel.getByText("This is the deepest level (5).", { exact: false })).toBeVisible();
  await expect(panel.getByRole("navigation", { name: "Side chats above this one" }).getByRole("button")).toHaveCount(4);
  // Its answers can't be highlighted: selecting words offers nothing.
  await expect(panel.getByRole("article", { name: "Answer" }).last().locator("[data-highlightable]")).toHaveCount(0);

  // The quote trail folds to the last quote, and a quote takes you back to its level.
  await panel.getByRole("button", { name: "Show only the last" }).click();
  await expect(panel.getByRole("button", { name: "“answer to”" })).toBeHidden();
  await panel.getByRole("button", { name: /Show how you got here/ }).click();
  await panel.getByRole("button", { name: "Back to level 2: question at level 2" }).first().click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 2");
  await panel.getByRole("button", { name: "Close branch" }).click();

  // Map: each level's card hangs off its parent's card.
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Map" }).click();
  const map = page.getByTestId("map-canvas");
  for (let l = 1; l <= 5; l++) await expect(map.getByRole("button", { name: `Branch: question at level ${l}` })).toBeVisible();
  const xs = [];
  for (let l = 1; l <= 5; l++) xs.push((await map.getByRole("button", { name: `Branch: question at level ${l}` }).boundingBox())!.x);
  for (let l = 1; l < 5; l++) expect(xs[l]!).toBeGreaterThan(xs[l - 1]!);

  // Revision: a nested side chat says where it sits.
  await page.getByRole("button", { name: /^Revision/ }).first().click();
  await expect(page.getByRole("article", { name: "question at level 3" }).getByText("Inside question at level 1 › question at level 2")).toBeVisible();
});

test("phone: the side chats above peek over the sheet as bars; a tap goes back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel } = await goDeep(page, 2);
  const bar = panel.getByRole("button", { name: "Back to level 1: question at level 1" });
  await expect(bar).toBeVisible();
  const b = (await bar.boundingBox())!;
  expect(b.width).toBeGreaterThan(300);
  await bar.click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("question at level 1");
});

test("a highlight across a formula keeps the maths in its quote, and its mark is found again after a reload", async ({ page }) => {
  const main = await chatWithOneAnswer(page, `odds [math] ${Date.now()}`);
  const answer = main.getByRole("article", { name: "Answer" }).last().locator("[data-highlightable]");
  await expect(answer.locator(".katex")).toHaveCount(1);
  // Drag from "chance" to "costs", across the formula.
  await answer.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let start: [Node, number] | null = null;
    let end: [Node, number] | null = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement?.closest(".katex")) continue;
      const t = n.textContent ?? "";
      if (!start && t.includes("chance")) start = [n, t.indexOf("chance")];
      if (t.includes("costs")) end = [n, t.indexOf("costs") + "costs".length];
    }
    const range = document.createRange();
    range.setStart(...start!);
    range.setEnd(...end!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  const quote = panel.getByRole("figure", { name: "You highlighted" }).getByRole("blockquote");
  await expect(quote).toContainText("\\frac{1}{6}");
  await expect(quote).toContainText("chance of a six is");
  await ask(panel, "why one in six here");

  await page.reload();
  await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get("branch-marks") ?? [])].map((r) => (r as Range).toString()).join("|"))).toContain("chance of a six");
});

test("selected words show a highlight colour (the colour name must not point at itself)", async ({ page }) => {
  await chatWithOneAnswer(page, `select colour ${Date.now()}`);
  const answer = page.getByRole("main").getByRole("article", { name: "Answer" }).last().locator("[data-highlightable]");
  const bg = await answer.evaluate((el) => getComputedStyle(el.querySelector("p") ?? el, "::selection").backgroundColor);
  expect(bg).toBe("rgb(255, 243, 191)");
  // Every colour name in the stylesheet resolves to something.
  const broken = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    return ["--hl-soft", "--hl", "--hl-edge", "--l2", "--l2s", "--teal"].filter((n) => css.getPropertyValue(n).trim() === "");
  });
  expect(broken).toEqual([]);
});
