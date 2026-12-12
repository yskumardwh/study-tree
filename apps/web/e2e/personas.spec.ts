import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Personas (11 Dec): pick who answers, an optional goal, your background set once (About you),
// your own personas, and changing persona mid-chat. The fake AI answers the same whatever the persona;
// what is sent to the AI is checked in the API tests.

// One shared server: About you and "the persona you used last" are shared by every test, so these run in order.
test.describe.configure({ mode: "serial" });

async function reset(request: APIRequestContext) {
  await request.put("/api/profile/background", { data: { background: "" } });
  await request.post("/api/conversations", { data: { personaId: "teacher" } }); // the last persona back to the default
}

test.beforeAll(async ({ request }) => reset(request));
test.afterAll(async ({ request }) => reset(request));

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

const picker = (page: Page) => page.getByRole("main").getByLabel("Answer as", { exact: true });
const pickedName = (page: Page) => picker(page).evaluate((s: HTMLSelectElement) => s.selectedOptions[0]?.textContent ?? "");

test("About you: asked once on a new chat; your background adds a switch to each chat", async ({ page }) => {
  await newChat(page);
  const card = page.getByRole("note", { name: "About you" });
  await expect(card).toContainText("Tell the AI a little about you");
  await expect(page.getByLabel("Use my background")).toHaveCount(0);

  await card.getByRole("button", { name: "Write it" }).click();
  const about = page.getByRole("dialog", { name: "About you" });
  await about.getByLabel("Your background").fill("Senior SDET, strong in Playwright");
  await about.getByRole("button", { name: "Save", exact: true }).click();
  await expect(about.getByRole("status")).toHaveText("Saved");
  await about.getByRole("button", { name: "Close" }).click();

  await expect(card).toHaveCount(0);
  await expect(page.getByLabel("Use my background")).toBeChecked();

  // Asked once: a new chat does not ask again, even after a reload.
  await newChat(page);
  await expect(page.getByRole("note", { name: "About you" })).toHaveCount(0);
  // The sidebar opens it again any time.
  await page.getByRole("button", { name: "About you" }).click();
  await expect(page.getByRole("dialog", { name: "About you" }).getByLabel("Your background")).toHaveValue("Senior SDET, strong in Playwright");
});

test("pick a persona and a goal; the chat keeps them and the next new chat starts on it", async ({ page, request }) => {
  await newChat(page);
  await expect.poll(() => pickedName(page)).toContain("Friendly teacher");
  await picker(page).selectOption({ label: "🎯 Exam coach" });
  await page.getByRole("main").getByLabel("Goal").fill("AWS exam next month");
  await page.getByLabel("Use my background").uncheck();
  const question = `What is an embedding ${Date.now()}`;
  await ask(page, question);

  // The setup line goes; the header says who answers.
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Answer as: Exam coach. Change" })).toBeVisible();
  const list = await (await request.get("/api/conversations")).json();
  const chat = list.conversations.find((c: { title: string }) => c.title === question);
  expect(chat).toMatchObject({ personaId: "exam-coach", goal: "AWS exam next month", useBackground: false });

  // Remembered for the next chat.
  await newChat(page);
  await expect.poll(() => pickedName(page)).toContain("Exam coach");
});

test("write your own persona from the picker; edit it and delete it in About you", async ({ page }) => {
  const name = `Principal Automation Architect ${Date.now() % 100000}`;
  await newChat(page);
  await picker(page).selectOption({ label: "＋ Write your own…" });
  const form = page.getByRole("dialog", { name: "Your own persona" });
  await expect(form.getByRole("button", { name: "Save persona" })).toBeDisabled();
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("Emoji").fill("🏛");
  await form.getByLabel("Who is answering").fill("a principal automation architect who has built test platforms for large teams");
  await form.getByLabel("How to answer").fill("Give trade-offs, not one answer.");
  await form.getByRole("button", { name: "Save persona" }).click();
  await expect(form).toHaveCount(0);
  await expect.poll(() => pickedName(page)).toBe(`🏛 ${name}`);

  await ask(page, `How should we split page objects ${Date.now()}`);
  await expect(page.getByRole("button", { name: `Answer as: ${name}. Change` })).toBeVisible();

  await page.getByRole("button", { name: "About you" }).click();
  const about = page.getByRole("dialog", { name: "About you" });
  const own = about.getByRole("region", { name: "Your personas" });
  await expect(own).toContainText(name);
  await expect(own).toContainText("Give trade-offs, not one answer.");
  await own.getByRole("button", { name: `Edit ${name}` }).click();
  const edit = page.getByRole("dialog", { name: "Edit persona" });
  await edit.getByLabel("Name").fill(`${name} v2`);
  await edit.getByRole("button", { name: "Save persona" }).click();
  await expect(own).toContainText(`${name} v2`);

  await own.getByRole("button", { name: `Delete ${name} v2` }).click();
  await own.getByRole("group", { name: `Delete ${name} v2?` }).getByRole("button", { name: "Delete" }).click();
  await expect(own).not.toContainText(name);
  await about.getByRole("button", { name: "Close" }).click();
  // The open chat used it: it goes back to the default persona.
  await expect(page.getByRole("button", { name: "Answer as: Friendly teacher. Change" })).toBeVisible();
});

test("change who answers mid-chat; a line marks where it changed", async ({ page }) => {
  await newChat(page);
  await picker(page).selectOption({ label: "📘 Friendly teacher" });
  const stamp = Date.now();
  await ask(page, `What is a flaky test ${stamp}`);
  await expect(page.getByRole("note").filter({ hasText: "From here: answering as" })).toHaveCount(0);

  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("menuitem", { name: "Answer as…" }).click();
  const dialog = page.getByRole("dialog", { name: "Answer as" });
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await dialog.getByLabel("Answer as", { exact: true }).selectOption({ label: "🛠 Senior engineer" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Answer as: Senior engineer. Change" })).toBeVisible();

  await ask(page, `How do teams fix flaky tests ${stamp}`);
  const line = page.getByRole("note").filter({ hasText: "From here: answering as" });
  await expect(line).toHaveCount(1);
  await expect(line).toHaveText("From here: answering as 🛠 Senior engineer");
  // It sits just before the question that got the new persona's answer.
  await expect(line.locator("xpath=following-sibling::article[1]")).toContainText(`How do teams fix flaky tests ${stamp}`);

  // The header label opens the same dialog; Esc closes it.
  await page.getByRole("button", { name: "Answer as: Senior engineer. Change" }).click();
  await expect(page.getByRole("dialog", { name: "Answer as" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Answer as" })).toHaveCount(0);
});
