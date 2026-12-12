import { expect, test } from "@playwright/test";

// The API runs with PROVIDER=fake and an in-memory database (playwright.config.ts),
// so answers are fixed: "Fake answer to: <your question>".

test("ask a question, see the streamed answer, and find it again after reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();

  const question = `what is chunking ${Date.now()}`;
  await page.getByRole("textbox", { name: "Your message" }).fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await expect(page.getByRole("article", { name: "Your message" }).last().getByRole("heading", { level: 2 }))
    .toHaveText(`Question 1${question}`);
  await expect(page.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);

  // The chat is named after the first question (F3), in the header and the sidebar.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(question);
  const chats = page.getByRole("navigation", { name: "Chats" });
  // The chat link (the outline tree under it repeats the question too).
  await expect(chats.getByRole("button", { name: question, exact: true }).first()).toHaveAttribute("aria-current", "page");

  // Saved on the server: a reload brings the same chat back.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(question);
  await expect(page.getByRole("article", { name: "Answer" }).last()).toContainText(`Fake answer to: ${question}`);
});

test("a slow load of the last chat never replaces a chat the learner just started", async ({ page }) => {
  // Make the first chat exist and be remembered, then slow down opening it.
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const first = `first chat ${Date.now()}`;
  await page.getByRole("textbox", { name: "Your message" }).fill(first);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(first);

  await page.route("**/api/conversations/*", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const isOldChatLoad = (r: { url(): string; method(): string }) =>
    r.url().includes("/api/conversations/") && r.method() === "GET";
  const loadSent = page.waitForRequest(isOldChatLoad);
  const slowLoad = page.waitForResponse((r) => isOldChatLoad(r.request()));
  await page.reload();
  await loadSent; // the slow load is in flight; now start a new chat before it lands
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New chat");
  // Let the slow load of the old chat arrive, then give React two frames to apply it (if it wrongly did).
  await slowLoad;
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("New chat");
});

test("Enter sends and Shift+Enter makes a new line", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const box = page.getByRole("textbox", { name: "Your message" });
  await box.fill("line one");
  await box.press("Shift+Enter");
  await box.pressSequentially("line two");
  await expect(box).toHaveValue("line one\nline two");
  await box.press("Enter");
  await expect(page.getByRole("article", { name: "Answer" }).last()).toContainText("Fake answer to: line one");
  await expect(box).toHaveValue("");
});

test("Send right after New chat uses that chat instead of making a second one", async ({ page }) => {
  await page.goto("/");
  await page.route("**/api/conversations", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  // Count only this page's own creates: other tests share the server and add chats at the same time.
  let creates = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/conversations")) creates++;
  });
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const question = `quick send ${Date.now()}`;
  await page.getByRole("textbox", { name: "Your message" }).fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(question);
  expect(creates).toBe(1);

  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(question);
});

test("a question sent the moment an answer finishes is not ignored", async ({ page }) => {
  // The app used to stay "busy" until the connection closed (up to ~0.5 s), silently dropping a quick Enter.
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  const box = main.getByRole("textbox", { name: "Your message" });
  await box.fill("quick one");
  await box.press("Enter");
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Fake answer to: quick one");
  await box.fill("quick two");
  await box.press("Enter");
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("Fake answer to: quick two");
  await expect(box).toHaveValue("");
});
