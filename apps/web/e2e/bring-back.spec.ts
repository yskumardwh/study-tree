import { expect, test, type Locator, type Page } from "@playwright/test";

// Bring back to main, the sidebar tree and What Claude saw (12 Dec).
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
    await expect(panel.locator(".b-back")).toHaveText(`question at level ${l - 1}`);
    await ask(panel, `question at level ${l}`);
  }
  return { main, panel };
}

test("bring back: write or draft what the side chat taught; it shows under the answer, with ✓, and stays after a reload", async ({ page }) => {
  const { main, panel } = await goDeep(page, 1);
  // The nudge under the side chat's answer opens an empty box.
  await panel.getByRole("button", { name: "Bring it back to the main chat" }).click();
  const box = panel.getByRole("textbox", { name: "What did you work out? One to three sentences." });
  await expect(box).toHaveValue("");
  await panel.getByRole("button", { name: "Draft it for me" }).click();
  await expect(box).toHaveValue(/^Fake draft: what 2 messages taught about answer to\./);
  await box.fill("A side chat lesson in my own words.");
  await panel.getByRole("button", { name: "Bring back to the main chat" }).click();
  await expect(panel.getByText("✓ Brought back to the main chat.")).toBeVisible();

  // In the main chat: the card under the answer, and a ✓ on the side chat's chip.
  const card = main.getByRole("article", { name: "Brought back from a side chat" });
  await expect(card).toContainText("Brought back from");
  await expect(card).toContainText("answer to");
  await expect(card).toContainText("A side chat lesson in my own words.");
  await expect(main.locator(".branch-note .bn-done")).toHaveCount(1);

  // Again replaces it (the ⋯ menu says so).
  await panel.getByRole("button", { name: "More" }).click();
  await panel.getByRole("menuitem", { name: "Bring back again" }).click();
  await expect(box).toHaveValue("A side chat lesson in my own words.");
  await box.fill("A better lesson.");
  await panel.getByRole("button", { name: "Bring back to the main chat" }).click();
  await expect(card).toContainText("A better lesson.");
  await expect(main.getByRole("article", { name: "Brought back from a side chat" })).toHaveCount(1);

  await page.reload();
  const again = page.getByRole("main").getByRole("article", { name: "Brought back from a side chat" });
  await expect(again).toContainText("A better lesson.");
  // Open side chat from the card.
  await again.getByRole("button", { name: "Open side chat" }).click();
  await expect(page.getByRole("complementary", { name: "Branch" }).getByText("✓ Brought back to the main chat.")).toBeVisible();
});

test("bring back: a side chat inside a side chat comes back one level up", async ({ page }) => {
  const { main, panel } = await goDeep(page, 2);
  await panel.getByRole("button", { name: "More" }).click();
  await panel.getByRole("menuitem", { name: "Bring back to level 1" }).click();
  await panel.getByRole("textbox", { name: "What did you work out? One to three sentences." }).fill("Deep lesson.");
  await panel.getByRole("button", { name: "Bring back to “question at level 1”" }).click();
  await panel.locator(".b-back").click(); // up to level 1
  await expect(panel.getByRole("article", { name: "Brought back from a side chat" })).toContainText("Deep lesson.");
  await expect(main.getByRole("article", { name: "Brought back from a side chat" })).toHaveCount(0);
});

test("learning flows up (13 Dec): level 1's note includes level 2's lesson, with headings and a link to level 2", async ({ page }) => {
  const { panel } = await goDeep(page, 2);
  await panel.getByRole("button", { name: "More" }).click();
  await panel.getByRole("menuitem", { name: "Bring back to level 1" }).click();
  await panel.getByRole("textbox", { name: "What did you work out? One to three sentences." }).fill("Deep lesson.");
  await panel.getByRole("button", { name: "Bring back to “question at level 1”" }).click();
  await panel.locator(".b-back").click(); // up to level 1

  // The draft for bringing level 1 back to the main chat already knows about level 2.
  await panel.getByRole("button", { name: "Bring it back to the main chat" }).click();
  await panel.getByRole("button", { name: "Draft it for me" }).click();
  await expect(panel.getByRole("textbox", { name: "What did you work out? One to three sentences." })).toHaveValue(/Deeper: question at level 2\.$/);

  await panel.getByRole("button", { name: "What I learned" }).click();
  const card = panel.getByRole("region", { name: "What I learned" });
  for (const h of ["Gist", "Key points", "Exact", "Still open", "Refs"]) await expect(card.getByRole("heading", { name: h })).toBeVisible();
  await expect(card.getByRole("list", { name: "Key points" })).toContainText("From deeper: question at level 2");
  await expect(card.getByRole("list", { name: "Still open" })).toHaveText("Fake open question?");
  await expect(card.getByRole("list", { name: "Refs" })).toContainText("Highlighted: “answer to”");
  await card.getByRole("list", { name: "Refs" }).getByRole("button", { name: "Side chat: question at level 2" }).click();
  await expect(panel.locator(".b-back")).toHaveText("question at level 1"); // now in level 2
});

test("notes (13 Dec): an exact value that isn't in the side chat is left out and shown as not found", async ({ page }) => {
  const { panel } = await goDeep(page, 1);
  await ask(panel, "and this? [exact-miss]");
  await panel.getByRole("button", { name: "What I learned" }).click();
  const card = panel.getByRole("region", { name: "What I learned" });
  await expect(card.getByRole("list", { name: "Exact" })).not.toContainText("Made-up value 42");
  await expect(card).toContainText("Not found in the chat, left out: Made-up value 42");
});

test("What Claude saw: who answered, the questions sent, the ones left out, and brought-back notes", async ({ page }) => {
  const main = await chatWithOneAnswer(page, `saw 1 ${Date.now()}`);
  // The first answer: nothing earlier.
  const first = main.getByRole("article", { name: "Answer" }).first();
  await first.getByRole("button", { name: "What Claude saw" }).click();
  await expect(first.getByRole("region", { name: "What Claude saw" })).toContainText("Nothing earlier: this was the first question.");
  await first.getByRole("button", { name: "What Claude saw" }).click();
  for (let i = 2; i <= 8; i++) {
    await main.getByRole("textbox", { name: "Your message" }).fill(`saw ${i}`);
    await main.getByRole("button", { name: "Send", exact: true }).click();
    await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: saw ${i}`);
  }
  const last = main.getByRole("article", { name: "Answer" }).last();
  await last.getByRole("button", { name: "What Claude saw" }).click();
  const saw = last.getByRole("region", { name: "What Claude saw" });
  await expect(saw).toContainText("(an AI persona)");
  await expect(saw).toContainText("Questions 2 to 7 and their answers.");
  await expect(saw).toContainText("Question 1 was left out: Claude sees the last 12 messages only.");
  await expect(saw.getByRole("button", { name: "Go to question 1" })).toBeVisible();
});

test("What Claude saw in a side chat lists each level; after bringing back, the next main answer lists the note", async ({ page }) => {
  const { main, panel } = await goDeep(page, 2);
  const answer = panel.getByRole("article", { name: "Answer" }).last();
  await answer.getByRole("button", { name: "What Claude saw" }).click();
  const saw = answer.getByRole("region", { name: "What Claude saw" });
  await expect(saw).toContainText("Question 1, up to the answer you highlighted.");
  await expect(saw).toContainText("Level 1, “question at level 1”: its last 2 messages");
  await expect(saw).toContainText("Nothing earlier: this was its first question.");

  await panel.locator(".b-back").click(); // level 1
  await panel.getByRole("button", { name: "Bring it back to the main chat" }).click();
  await panel.getByRole("textbox", { name: "What did you work out? One to three sentences." }).fill("Level one lesson.");
  await panel.getByRole("button", { name: "Bring back to the main chat" }).click();
  await main.getByRole("textbox", { name: "Your message" }).fill("after bringing back");
  await main.getByRole("button", { name: "Send", exact: true }).click();
  const next = main.getByRole("article", { name: "Answer" }).last();
  await expect(next).toContainText("Fake answer to: after bringing back");
  await next.getByRole("button", { name: "What Claude saw" }).click();
  await expect(next.getByRole("region", { name: "What Claude saw" })).toContainText("1 note from side chats:");
});

test("sidebar graph: main lane, side chats in their own lanes, a merge row when brought back; rows open; Open map", async ({ page }) => {
  const { main, panel } = await goDeep(page, 2);
  const outline = page.getByRole("list", { name: "Chat outline" });
  const lanes = await outline.locator("[data-g]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.lane));
  expect(lanes).toEqual(["0", "1", "2"]);
  await expect(outline.getByRole("button", { name: "Branch: question at level 2" })).toHaveAttribute("aria-current", "true");
  // 13 Dec: "You are here" is under the side chat you're in, not under the main question.
  await expect(outline.locator(".here-tag")).toHaveCount(1);
  await expect(outline.locator("li.t-leaf.nested > .here-tag")).toHaveText("You are here");
  // The lanes are drawn: a main dot, two side chat dots, and a ring on where you are.
  const svg = page.locator(".g-lanes");
  await expect(svg.locator("circle.g-q")).toHaveCount(1);
  await expect(svg.locator("circle.g-ring")).toHaveCount(1);

  // Bring level 1 back: a merge row appears in the main lane.
  await outline.getByRole("button", { name: "Branch: question at level 1" }).click();
  await panel.getByRole("button", { name: "Bring it back to the main chat" }).click();
  await panel.getByRole("textbox", { name: "What did you work out? One to three sentences." }).fill("Merged.");
  await panel.getByRole("button", { name: "Bring back to the main chat" }).click();
  await expect(outline.locator(".g-merge")).toHaveText("✓ Brought back “answer to”");
  // A side chat with more than one question shows how many.
  await ask(panel, "one more at level 1");
  await expect(outline.getByRole("button", { name: "Branch: question at level 1" })).toContainText("2 questions");
  await expect(outline.locator(".g-merge")).toHaveAttribute("data-lane", "0");
  await expect(svg.locator("text.g-tick")).toHaveCount(1);

  await page.getByRole("button", { name: "Open map" }).click();
  await expect(page.getByTestId("map-canvas")).toBeVisible();
  await expect(main).toBeVisible();
});
