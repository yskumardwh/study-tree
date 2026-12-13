import { expect, test, type Page } from "@playwright/test";

// Topics dashboard (13 Dec). The fake provider names a chat's topic from "[topic:X]", else from the question's first word.

async function chatAbout(page: Page, question: string) {
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Fake answer to:");
}

const topicsPage = (page: Page) => page.getByRole("navigation", { name: "Chats" }).locator("..").getByRole("button", { name: /^Topics/ }).first();

test("tiles per topic from the naming call; a topic's page; rename merges two topics", async ({ page }) => {
  const s = Date.now();
  await page.goto("/");
  await chatAbout(page, `what is RAG [topic:Rag${s}]`);
  await expect(page.getByRole("button", { name: `Topic: Rag${s}. Change` })).toBeVisible();
  await chatAbout(page, `vector stores [topic:Vec${s}]`);
  await page.getByRole("button", { name: "Topics", exact: false }).filter({ hasText: /^Topics/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Topics" })).toBeVisible();

  const tile = page.getByRole("button", { name: `Topic: Rag${s}`, exact: true });
  await expect(tile).toContainText("1 chat · 0 side chats · 1 question");
  await expect(tile).toContainText("Last studied today");
  await tile.click();
  await expect(page.getByRole("region", { name: "Its chats and side chats" })).toContainText("what is RAG");
  const name = page.getByRole("textbox", { name: /Topic name/ });
  await name.fill(`Vec${s}`);
  await name.press("Enter");
  await expect(page.getByRole("main").getByRole("status")).toHaveText(`Merged into “Vec${s}”.`);
  await expect(page.getByRole("region", { name: "Its chats and side chats" })).toContainText("vector stores");
  await page.getByRole("button", { name: "‹ All topics" }).click();
  await expect(page.getByRole("button", { name: `Topic: Vec${s}`, exact: true })).toContainText("2 chats");
  await expect(page.getByRole("button", { name: `Topic: Rag${s}`, exact: true })).toHaveCount(0);

  // Opening a chat from its topic.
  await page.getByRole("button", { name: `Topic: Vec${s}`, exact: true }).click();
  await page.getByRole("region", { name: "Its chats and side chats" }).getByRole("button", { name: /vector stores/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("vector stores");
});

test("set a chat's topic from its tag; Suggest topics asks first, then fills chats without one", async ({ page }) => {
  const s = Date.now();
  await page.goto("/");
  await chatAbout(page, `untitled thing ${s}`);
  // Claude (fake) suggested "Untitled"; you change it from the tag.
  await page.getByRole("button", { name: "Topic: Untitled. Change" }).click();
  const pick = page.getByRole("dialog", { name: /^Topic for/ });
  await pick.getByRole("textbox", { name: "New topic" }).fill(`Mine${s}`);
  await pick.getByRole("textbox", { name: "New topic" }).press("Enter");
  await expect(page.getByRole("button", { name: `Topic: Mine${s}. Change` })).toBeVisible();
  // Claude never changes a topic you set; "No topic" clears it.
  await page.getByRole("button", { name: `Topic: Mine${s}. Change` }).click();
  await page.getByRole("dialog", { name: /^Topic for/ }).getByRole("button", { name: "No topic" }).click();
  await expect(page.getByRole("button", { name: /^Add a topic to/ })).toBeVisible();
  // "No topic" stays after the next answer (13 Dec).
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill("one more");
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Add a topic to/ })).toBeVisible();

  // A chat with no topic that you didn't clear: its naming fails, so Suggest topics has one to fill.
  await chatAbout(page, `plain [name-fails] ${s}`);

  await page.getByRole("button", { name: "Topics", exact: false }).filter({ hasText: /^Topics/ }).first().click();
  await expect(page.getByRole("button", { name: "Topic: No topic yet", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Suggest topics for/ }).click();
  const ask = page.getByRole("group", { name: "Suggest topics" });
  await expect(ask).toContainText("Chat names stay as they are.");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await page.getByRole("button", { name: /^Suggest topics for/ }).click();
  await page.getByRole("group", { name: "Suggest topics" }).getByRole("button", { name: "Suggest topics" }).click();
  // The fake fails again on this chat; filling is checked in the API tests (topics.test.ts).
  await expect(page.getByRole("main").getByRole("status")).toContainText("Claude suggested topics for 0 chats; 1 could not be done");
});

test("a chat you renamed before its first answer still gets a topic, and keeps your name", async ({ page }) => {
  const s = Date.now();
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await page.getByRole("button", { name: "Rename chat" }).click();
  const title = page.getByRole("textbox", { name: "Chat title" });
  await title.fill(`Subnets${s} for my exam`);
  await title.press("Enter");
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill("what is a subnet");
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Fake answer to:");
  await expect(page.getByRole("button", { name: `Topic: Subnets${s}. Change` })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Subnets${s} for my exam`);
});
