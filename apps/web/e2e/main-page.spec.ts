import { expect, test, type Page } from "@playwright/test";

// Main page (11 Dec, night): fixes 1-3 (header, greetings, fold icon), A answer tools, B cost meter,
// C branching tip, D edit your last question, E your notes in the margin.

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

/** Selects the first `n` characters of an answer's text. */
async function select(page: Page, answer: number, n: number) {
  await page.getByRole("main").getByRole("article", { name: "Answer" }).nth(answer).locator("[data-highlightable]")
    .evaluate((el, count) => {
      const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, count);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }, n);
}

const latest = (page: Page) => page.getByRole("main").locator(".msg.assistant.latest");

test("fix 1: on a laptop with a branch open, the chat name keeps its room and the rest is in ⋯", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await newChat(page);
  const stamp = Date.now();
  for (const q of ["one", "two", "three"]) await ask(page, `Understanding retrieval ${q} ${stamp}`);
  await select(page, 1, 4); // question 1 is folded: its answer is not on screen
  await page.getByRole("button", { name: "Ask about this" }).click();
  await expect(page.getByRole("complementary", { name: "Branch" })).toBeVisible();

  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toBeVisible();
  const t = (await title.boundingBox())!;
  expect(t.width).toBeGreaterThan(150);
  const tools = (await page.locator(".head-tools").boundingBox())!;
  expect(t.x + t.width).toBeLessThanOrEqual(tools.x);
  // The fold buttons are on their own line, under the header.
  await expect(page.locator(".fold-bar").getByRole("button", { name: /folded · Unfold all/ })).toBeVisible();
  // Text size and Study cards: in the menu here.
  await expect(page.getByRole("button", { name: "Large text" })).toBeHidden();
  await page.getByRole("button", { name: "Chat options" }).click();
  const menu = page.getByRole("menu", { name: "Chat options" });
  await expect(menu.getByRole("menuitemcheckbox", { name: "Larger text" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Study cards" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("complementary", { name: "Branch" })).toBeVisible(); // Esc closed only the menu
});

test("fix 2 and 3: greetings fold into one line, numbers stay; Fold has a drawn arrow", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  await ask(page, "hi");
  await ask(page, "hello");
  await ask(page, `what is RAG ${Date.now()}`);
  const line = main.getByRole("button", { name: "2 greetings · show" });
  await expect(line).toBeVisible();
  await expect(main.getByRole("heading", { level: 2, name: /^Question 1\s*hi/ })).toHaveCount(0);
  await expect(main.getByRole("heading", { level: 2, name: /^Question 3\s*what is RAG/ })).toBeVisible();
  await line.click();
  await expect(main.getByRole("button", { name: /^Question 1\s*hi/ })).toBeVisible(); // folded, but there
  await main.getByRole("button", { name: "2 greetings · hide" }).click();
  await expect(main.getByRole("button", { name: /^Question 1\s*hi/ })).toHaveCount(0);

  const fold = main.getByRole("button", { name: "Fold question 3" });
  await expect(fold).toHaveText("Fold");
  await expect(fold.locator("svg.fold-ic")).toHaveCount(1);
});

test("A and B: tools under each answer, and what the chat used", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await newChat(page);
  const main = page.getByRole("main");
  const q = `chunking ${Date.now()}`;
  await ask(page, q);
  const tools = latest(page).getByRole("group", { name: "Answer tools" });
  for (const name of ["Copy answer", "Explain more simply", "Give an example", "Draw it", "Answer again"]) {
    await expect(tools.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(tools.locator(".a-cost")).toHaveText(/^\d+ tokens$/); // fake answers have no price

  // B: the chat's total in the header grows with each answer.
  const cost = page.locator(".head-cost");
  await expect(cost).toHaveText(/^\d+ tokens$/);
  const before = Number((await cost.textContent())!.split(" ")[0]);

  await tools.getByRole("button", { name: "Copy answer" }).click();
  await expect(tools.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`Fake answer to: ${q}`);

  await tools.getByRole("button", { name: "Explain more simply" }).click();
  await expect(main.getByRole("heading", { level: 2, name: /Explain your last answer more simply\./ })).toBeVisible();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Explain your last answer more simply.");
  await expect.poll(async () => Number((await cost.textContent())!.split(" ")[0])).toBeGreaterThan(before);

  // An older answer: its tools stay, quiet; pointing at it shows the full buttons (small parts, 12 Dec).
  const first = main.getByRole("article", { name: "Answer" }).first();
  const older = first.getByRole("group", { name: "Answer tools" });
  await page.mouse.move(2, 2); // the mouse was left over the first answer by the click
  await expect(older).toBeVisible();
  await expect(older.getByRole("button", { name: "Give an example" })).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await first.hover();
  await expect(older.getByRole("button", { name: "Give an example" })).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(older.getByRole("button", { name: "Answer again" })).toHaveCount(0);
  await older.getByRole("button", { name: "Give an example" }).click();
  await expect(main.getByRole("heading", { level: 2, name: new RegExp(`Give me a simple example for your answer to “${q}”`) })).toBeVisible();

  await page.getByRole("button", { name: "Chat options" }).click();
  await expect(page.getByRole("menu", { name: "Chat options" })).toContainText("This chat:");
});

test("A: Answer again keeps the old answer as a version; works with a side chat on it, in side chats, and with a wish (13 Dec)", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  const q = `again ${Date.now()}`;
  await ask(page, q);
  await latest(page).getByRole("button", { name: "Answer again" }).click();
  const versions = latest(page).getByRole("group", { name: "Answer versions" });
  await expect(versions).toContainText("Version 2 of 2");
  await expect(latest(page)).toContainText(`Fake answer to: ${q}`);
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(1);
  await expect(main.getByRole("heading", { level: 2 })).toHaveCount(1);
  await versions.getByRole("button", { name: "Previous version" }).click();
  await expect(versions).toContainText("Version 1 of 2");
  await expect(versions.getByRole("button", { name: "Previous version" })).toBeDisabled();

  await select(page, 0, 4);
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill("why fake?");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("article", { name: "Answer" })).toContainText("why fake?");

  // In the side chat: Answer again there too.
  await panel.getByRole("button", { name: "Answer again" }).click();
  await expect(panel.getByRole("group", { name: "Answer versions" })).toContainText("Version 2 of 2");
  await panel.getByRole("button", { name: "Close branch" }).click();

  // The main answer has a side chat now, and can still be answered again, here with a wish.
  await latest(page).getByRole("button", { name: "Answer differently" }).click();
  await latest(page).getByRole("menuitem", { name: "Again, more simply" }).click();
  await expect(versions).toContainText("Version 3 of 3");
  await expect(latest(page)).toContainText("more simply");
  await expect(page.getByRole("list", { name: "Chat outline" }).getByRole("button", { name: "Branch: Fake: why fake?" })).toBeVisible();
});

test("C: a one-time tip on branching; the message box says it too", async ({ page }) => {
  await newChat(page);
  const box = page.getByRole("main").getByRole("textbox", { name: "Your message" });
  await expect(box).toHaveAttribute("placeholder", "Ask a question");
  await ask(page, `tip ${Date.now()}`);
  await expect(box).toHaveAttribute("placeholder", "Ask a question, or select words above to branch");
  const tip = latest(page).getByRole("note");
  await expect(tip).toContainText("select any words in an answer");
  await tip.getByRole("button", { name: "Close tip" }).click();
  await expect(page.getByRole("note")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("main").getByRole("article", { name: "Answer" })).toHaveCount(1);
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("D: edit your last question and ask it again", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  const stamp = Date.now();
  await ask(page, `first ${stamp}`);
  await ask(page, `waht is RAG ${stamp}`);
  await expect(main.getByRole("button", { name: "Edit your last question" })).toHaveCount(1); // only the last
  await main.getByRole("button", { name: "Edit your last question" }).click();
  const edit = main.getByRole("textbox", { name: "Edit your question" });
  await expect(edit).toHaveValue(`waht is RAG ${stamp}`);
  await edit.press("Escape");
  await expect(edit).toBeHidden();

  await main.getByRole("button", { name: "Edit your last question" }).click();
  await edit.fill(`what is RAG ${stamp}`);
  await main.getByRole("button", { name: "Ask again" }).click();
  await expect(main.getByRole("heading", { level: 2, name: new RegExp(`what is RAG ${stamp}`) })).toBeVisible();
  await expect(latest(page)).toContainText(`Fake answer to: what is RAG ${stamp}`);
  await expect(main.getByText(`waht is RAG ${stamp}`)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("main").getByRole("heading", { level: 2, name: new RegExp(`what is RAG ${stamp}`) })).toBeVisible();
});

test("E: a note on selected words; edit, reload, Revision, delete", async ({ page }) => {
  await newChat(page);
  const main = page.getByRole("main");
  const stamp = Date.now();
  await ask(page, `notes ${stamp}`);
  await select(page, 0, 4);
  await page.getByRole("button", { name: "Add a note" }).click();
  const box = page.getByRole("dialog", { name: "New note" });
  await expect(box).toContainText("Your note on “Fake”");
  await box.getByRole("textbox", { name: "Your note" }).fill("Fake means made up by the test server.");
  await box.getByRole("textbox", { name: "Your note" }).press("Enter");
  await expect(box).toBeHidden();
  const card = main.getByRole("article", { name: "Your note" });
  await expect(card).toContainText("Fake means made up by the test server.");
  await expect(card).toContainText("on “Fake”");
  // 13 Dec: an answer with a note can be answered again (the old one is kept as a version).
  await expect(latest(page).getByRole("button", { name: "Answer again" })).toHaveCount(1);

  await card.getByRole("button", { name: "Edit" }).click();
  const mine = `Fake = made up. ${stamp}`;
  await card.getByRole("textbox", { name: "Your note" }).fill(mine);
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card).toContainText(mine);
  await page.reload();
  await expect(page.getByRole("main").getByRole("article", { name: "Your note" })).toContainText(mine);

  // Revision lists every note (other tests' too, on this shared test server): find this one.
  await page.getByRole("button", { name: /Revision/ }).first().click();
  const notes = page.getByRole("region", { name: "Your notes" });
  const onRevision = notes.getByRole("article").filter({ hasText: mine });
  await expect(onRevision).toContainText(`notes ${stamp}`); // the question it was written under
  await onRevision.getByRole("button", { name: "Open in chat" }).click();
  const again = page.getByRole("main").getByRole("article", { name: "Your note" });
  await expect(again).toBeVisible();

  await again.getByRole("button", { name: "Delete" }).click();
  await again.getByRole("button", { name: "Delete" }).click(); // "Delete this note?"
  await expect(page.getByRole("main").getByRole("article", { name: "Your note" })).toHaveCount(0);
});

test("E: on a wide screen the note sits beside the answer, on the left", async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  await newChat(page);
  await ask(page, `wide notes ${Date.now()}`);
  await select(page, 0, 4);
  await page.getByRole("button", { name: "Add a note" }).click();
  await page.getByRole("dialog", { name: "New note" }).getByRole("textbox", { name: "Your note" }).fill("beside");
  await page.getByRole("button", { name: "Save note" }).click();
  const card = (await page.getByRole("main").getByRole("article", { name: "Your note" }).boundingBox())!;
  const answer = (await page.getByRole("main").locator("[data-highlightable]").first().boundingBox())!;
  expect(card.x + card.width).toBeLessThan(answer.x);
  expect(Math.abs(card.y - answer.y)).toBeLessThan(80);
});
