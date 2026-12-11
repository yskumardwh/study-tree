import { expect, test, type Page } from "@playwright/test";

// Proposal 2026-12-10 (approved): highlight marks, "Open existing branch", "Try again", outline tree, map.
// Fake provider: an answer is "Fake answer to: <what the AI was last sent>".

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
  await page.getByRole("main").getByRole("article", { name: "Answer" }).nth(answerIndex).locator("[data-highlightable]")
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
          return;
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

test("the highlighted text is marked, and clicking it opens its branch", async ({ page }) => {
  await newChat(page);
  const q = `marks ${Date.now()}`;
  await ask(page, q);
  const panel = await branchOn(page, 0, "answer", "what does answer mean here?");
  await panel.getByRole("button", { name: "Close branch" }).click();

  // One mark, covering exactly the highlighted word.
  const marked = await page.evaluate(() => {
    const h = CSS.highlights.get("branch-marks");
    return h ? [...h].map((r) => r.toString()) : [];
  });
  expect(marked).toEqual(["answer"]);

  // Click the middle of the marked word.
  const box = await page.evaluate(() => {
    const r = ([...CSS.highlights.get("branch-marks")!][0] as Range).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y);
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("what does answer mean here?");
});

test("selecting text that already has a branch offers to open it instead of making a second one", async ({ page }) => {
  await newChat(page);
  await ask(page, `existing ${Date.now()}`);
  const panel = await branchOn(page, 0, "Fake answer", "what is a fake answer here?");
  await panel.getByRole("button", { name: "Close branch" }).click();

  await selectInAnswer(page, 0, "answer");
  await page.getByRole("button", { name: "Open existing branch" }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("what is a fake answer here?");
  await expect(page.getByRole("main").getByRole("button", { name: /^Branch: / })).toHaveCount(1);
});

test("a question with no answer can be tried again, without a second copy", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  const q = `hello [fail-once] ${Date.now()}`;
  await main.getByRole("textbox", { name: "Your message" }).fill(q);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("alert")).toContainText("Fake failure");
  await expect(main.getByText("No answer.")).toBeVisible();

  await main.getByRole("button", { name: "Try again" }).click();
  await expect(main.getByRole("article", { name: "Answer" })).toContainText(`Fake answer to: ${q}`);
  await expect(main.getByRole("article", { name: "Your message" })).toHaveCount(1);
  await expect(main.getByRole("button", { name: "Try again" })).toBeHidden();
  await expect(main.getByRole("alert")).toBeHidden();

  await page.reload();
  await expect(main.getByRole("article", { name: "Your message" })).toHaveCount(1);
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(1);
});

test("the outline tree lists the questions and their branches, and jumps to them", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `first ${stamp}`);
  await ask(page, `second ${stamp}`);
  const panel = await branchOn(page, 0, "Fake", "why is the first answer fake?");
  await panel.getByRole("button", { name: "Close branch" }).click();

  const outline = page.getByRole("navigation", { name: "Chats" }).getByRole("list", { name: "Chat outline" });
  await expect(outline.getByRole("button")).toHaveText([`1first ${stamp}`, "why is the first answer fake?", `2second ${stamp}`]);
  await expect(page.getByRole("main").getByText("2 questions, 1 branch")).toBeVisible();

  await outline.getByRole("button", { name: "why is the first answer fake?" }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("why is the first answer fake?");
  await expect(outline.getByRole("button", { name: "why is the first answer fake?" })).toHaveAttribute("aria-current", "true");

  await outline.getByRole("button", { name: `first ${stamp}` }).click();
  await expect(page.getByRole("main").getByRole("article", { name: "Your message" }).first()).toHaveClass(/flash/);
});

test("the map shows the chat as boxes; a branch box opens the branch, a question box goes back to the chat", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `alpha ${stamp}`);
  await ask(page, `beta ${stamp}`);
  const panel = await branchOn(page, 1, "Fake", "what is beta really?");
  await panel.getByRole("button", { name: "Close branch" }).click();

  const view = page.getByRole("group", { name: "View" });
  await view.getByRole("button", { name: "Map" }).click();
  const map = page.getByRole("region", { name: "Chat map" });
  await expect(map.getByRole("button", { name: /^Question/ })).toHaveCount(2);
  await expect(map.getByRole("button", { name: `Question 2: beta ${stamp}` })).toBeVisible();

  await map.getByRole("button", { name: "Branch: what is beta really?" }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("what is beta really?");
  await expect(map.getByRole("button", { name: "Branch: what is beta really?" })).toHaveAttribute("aria-current", "true");

  await map.getByRole("button", { name: `Question 1: alpha ${stamp}` }).click();
  await expect(view.getByRole("button", { name: "Chat" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("main").getByRole("article", { name: "Your message" }).first()).toHaveClass(/flash/);
});

test("the map moves like a canvas: drag, wheel, zoom buttons, keys", async ({ page }) => {
  await newChat(page);
  const stamp = Date.now();
  await ask(page, `pan one ${stamp}`);
  await ask(page, `pan two ${stamp}`);
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Map" }).click();
  const map = page.getByRole("region", { name: "Chat map" });
  const node = map.getByRole("button", { name: `Question 1: pan one ${stamp}` });
  const zoom = page.getByRole("group", { name: "Zoom" });
  await expect(zoom.locator("output")).toHaveText("100%");
  const start = (await node.boundingBox())!;

  // Drag the empty background: the boxes move with the mouse.
  const area = (await map.boundingBox())!;
  const from = { x: area.x + area.width - 60, y: area.y + 40 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
  await page.mouse.move(from.x + 120, from.y + 80, { steps: 4 });
  await page.mouse.up();
  const dragged = (await node.boundingBox())!;
  expect(Math.round(dragged.x - start.x)).toBe(120);
  expect(Math.round(dragged.y - start.y)).toBe(80);

  // Zoom in with the button: boxes get bigger.
  await zoom.getByRole("button", { name: "Zoom in" }).click();
  await expect(zoom.locator("output")).toHaveText("120%");
  expect(Math.round((await node.boundingBox())!.width)).toBe(300);

  // Fit puts the whole map back at the start.
  await zoom.getByRole("button", { name: "Fit" }).click();
  await expect(zoom.locator("output")).toHaveText("100%");
  expect(await node.boundingBox()).toEqual(start);

  // Ctrl + wheel zooms; a plain wheel scrolls.
  await page.mouse.move(area.x + 200, area.y + 200);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await page.keyboard.up("Control");
  await expect(zoom.locator("output")).not.toHaveText("100%");
  await zoom.getByRole("button", { name: "Fit" }).click();
  await page.mouse.move(area.x + 200, area.y + 200); // back over the map (the toolbar is outside it)
  await page.mouse.wheel(0, 50);
  await expect.poll(async () => Math.round((await node.boundingBox())!.y)).toBe(Math.round(start.y - 50));

  // Keyboard: arrows move, + zooms.
  await zoom.getByRole("button", { name: "Fit" }).click();
  await map.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await node.boundingBox())!.x)).toBe(Math.round(start.x - 60));
  await page.keyboard.press("+");
  await expect(zoom.locator("output")).toHaveText("120%");

  // After all that (and Fit, so the box is fully in view), a box is still a button.
  await page.keyboard.press("0");
  await node.click();
  await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "Chat" })).toHaveAttribute("aria-pressed", "true");
});
