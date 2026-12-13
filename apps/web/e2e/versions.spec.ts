import { expect, test, type Locator, type Page } from "@playwright/test";

// Answer versions quick wins (13 Dec): a side chat remembers its version; delete a version.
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

const versionsOf = (main: Locator) => main.getByRole("article", { name: "Answer" }).last().getByRole("group", { name: "Answer versions" });

test("a side chat remembers the version it started on; Show version brings it back", async ({ page }) => {
  const q = `versions ${Date.now()}`;
  const main = await chatWithOneAnswer(page, q);
  await main.getByRole("button", { name: "Answer again", exact: true }).last().click();
  const versions = versionsOf(main);
  await expect(versions).toContainText("Version 2 of 2");
  // Back to version 1, then a side chat on its words.
  await versions.getByRole("button", { name: "Previous version" }).click();
  await expect(versions).toContainText("Version 1 of 2");
  await selectIn(main, "Fake answer");
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  await ask(panel, "why so?");
  await expect(panel.getByRole("note").filter({ hasText: "Started on" })).toHaveCount(0); // same version: no line

  // Showing version 2 makes the line appear; its button goes back to version 1 and the line goes.
  await versions.getByRole("button", { name: "Next version" }).click();
  await expect(versions).toContainText("Version 2 of 2");
  const line = panel.getByRole("note").filter({ hasText: "Started on version 1 of this answer." });
  await expect(line).toBeVisible();
  await line.getByRole("button", { name: "Show version 1" }).click();
  await expect(versions).toContainText("Version 1 of 2");
  await expect(line).toHaveCount(0);
});

test("delete a version: asked in place; Cancel keeps it; numbers don't shift; the last one has no versions row", async ({ page }) => {
  const q = `delete versions ${Date.now()}`;
  const main = await chatWithOneAnswer(page, q);
  await main.getByRole("button", { name: "Answer again", exact: true }).last().click();
  await expect(versionsOf(main)).toContainText("Version 2 of 2");
  await main.getByRole("button", { name: "Answer differently" }).last().click();
  await main.getByRole("menuitem", { name: "Again, with an example" }).click();
  const versions = versionsOf(main);
  await expect(versions).toContainText("Version 3 of 3");
  await versions.getByRole("button", { name: "Previous version" }).click();
  await expect(versions).toContainText("Version 2 of 3");

  await versions.getByRole("button", { name: "Delete this version" }).click();
  const askBox = versions.getByRole("group", { name: "Delete this version?" });
  await expect(askBox).toContainText("Delete version 2? This can't be undone.");
  await askBox.getByRole("button", { name: "Cancel" }).click();
  await expect(askBox).toHaveCount(0);
  await expect(versions).toContainText("Version 2 of 3");

  await versions.getByRole("button", { name: "Delete this version" }).click();
  await versions.getByRole("group", { name: "Delete this version?" }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(versions).toContainText("Version 3 · 2 versions"); // the newest left shows; 2 is gone
  await versions.getByRole("button", { name: "Previous version" }).click();
  await expect(versions).toContainText("Version 1 · 2 versions");
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${q}`);

  await versions.getByRole("button", { name: "Delete this version" }).click();
  await versions.getByRole("group", { name: "Delete this version?" }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(versionsOf(main)).toHaveCount(0);
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("worked example");
});
