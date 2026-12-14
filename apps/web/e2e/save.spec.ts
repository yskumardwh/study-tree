import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";

// Save as PDF, Word or Markdown (13 Dec). Fake provider; files are made in the browser.

/** The files inside a .docx (a zip), by name. Only what the tests need: stored or deflated entries. */
function unzip(path: string): Map<string, Buffer> {
  const buf = readFileSync(path);
  const files = new Map<string, Buffer>();
  let i = 0;
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.toString("utf8", i + 30, i + 30 + nameLen);
    const start = i + 30 + nameLen + extraLen;
    const raw = buf.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(raw) : raw);
    i = start + size;
  }
  return files;
}

async function chatWith(page: Page, question: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(question);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("button", { name: "Stop" })).toBeHidden();
  return main;
}

async function sideChat(page: Page, main: Locator, question: string) {
  await main.getByRole("article", { name: "Answer" }).first().locator("[data-highlightable]").first()
    .evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n = walker.nextNode();
      while (n && (n.textContent ?? "").trim().length < 4) n = walker.nextNode();
      const range = document.createRange();
      range.setStart(n!, 0);
      range.setEnd(n!, 4);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
  await page.getByRole("button", { name: "Ask about this" }).click();
  const panel = page.getByRole("complementary", { name: "Branch" });
  await panel.getByRole("textbox", { name: "Your question about the highlight" }).fill(question);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("article", { name: "Answer" }).last()).toContainText(question);
  await expect(panel.getByRole("button", { name: "Stop" })).toBeHidden();
  return panel;
}

async function pick(page: Page, scope: Locator, item: RegExp) {
  const download = page.waitForEvent("download");
  await scope.getByRole("menu", { name: "Save as" }).getByRole("menuitem", { name: item }).click();
  return download;
}

test("a note saves as Markdown and Word, with its headings", async ({ page }) => {
  const main = await chatWith(page, `note save ${Date.now()}`);
  const panel = await sideChat(page, main, "why so?");
  await panel.getByRole("button", { name: "What I learned" }).click();
  const card = panel.getByRole("region", { name: "What I learned" });
  await expect(card.getByRole("heading", { name: "Gist" })).toBeVisible();

  await card.getByRole("button", { name: "Save note" }).click();
  const md = await pick(page, card, /^Markdown/);
  expect(md.suggestedFilename()).toBe("What I learned Fake why so.md");
  const text = readFileSync((await md.path())!, "utf8");
  for (const s of ["# What I learned: Fake: why so?", "*Gist*", "*Key points*", "- Fake point three.", "*Still open*", "*Refs*"]) expect(text).toContain(s);
  await expect(card.getByRole("status")).toHaveText("Downloaded What I learned Fake why so.md.");

  await card.getByRole("button", { name: "Save note" }).click();
  const word = await pick(page, card, /^Word/);
  expect(word.suggestedFilename()).toBe("What I learned Fake why so.docx");
  const xml = unzip((await word.path())!).get("word/document.xml")!.toString("utf8");
  expect(xml).toContain("What I learned: Fake: why so?");
  expect(xml).toContain("Fake point three.");
  expect(xml).toMatch(/w:pStyle w:val="Heading4"[\s\S]*Key points/);
});

test("a whole chat saves with its side chats under their answer; Word has the diagram as a picture and the table", async ({ page }) => {
  const stamp = Date.now();
  const main = await chatWith(page, `whole chat ${stamp} [diagram]`);
  await expect(main.locator(".diagram-svg svg")).toBeVisible();
  await main.getByRole("textbox", { name: "Your message" }).fill(`then a table ${stamp} [table]`);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByRole("button", { name: "Stop" })).toBeHidden();
  await sideChat(page, main, "what is this part?");

  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("menuitem", { name: "Save this chat…" }).click();
  const box = page.locator(".save-chat");
  const md = await pick(page, box, /^Markdown/);
  const text = readFileSync((await md.path())!, "utf8");
  expect(text).toContain(`## whole chat ${stamp} [diagram]`);
  expect(text).toContain("```mermaid");
  expect(text).toContain("### Side chat: what is this part?");
  expect(text).toContain("**You asked:** what is this part?");
  // The side chat comes before the second question: under the answer it came from.
  expect(text.indexOf("Side chat: what is this part?")).toBeLessThan(text.indexOf(`## then a table ${stamp}`));

  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("menuitem", { name: "Save this chat…" }).click();
  const word = await pick(page, box, /^Word/);
  const files = unzip((await word.path())!);
  const xml = files.get("word/document.xml")!.toString("utf8");
  expect(xml).toContain("Side chat: what is this part?");
  expect(xml).toContain("<w:tbl>");
  expect([...files.keys()].some((n) => /^word\/media\/.+\.png$/.test(n))).toBe(true); // the diagram, as a picture
});

test("PDF: the print window gets the whole chat; a topic page saves its notes as one revision sheet", async ({ page }) => {
  const stamp = Date.now();
  const main = await chatWith(page, `pdf chat ${stamp}`);
  const panel = await sideChat(page, main, `why? [topic:Sheet${stamp}]`);
  await panel.getByRole("button", { name: "What I learned" }).click();
  await expect(panel.getByRole("region", { name: "What I learned" }).getByRole("heading", { name: "Gist" })).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as { printed: string | null }).printed = null;
    window.print = () => {
      (window as unknown as { printed: string | null }).printed = document.getElementById("print-root")?.innerText ?? "";
    };
  });
  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("menuitem", { name: "Save this chat…" }).click();
  await page.locator(".save-chat").getByRole("menuitem", { name: /^PDF/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: string | null }).printed)).toContain(`pdf chat ${stamp}`);
  const printed = (await page.evaluate(() => (window as unknown as { printed: string | null }).printed))!;
  expect(printed).toContain("Side chat: Fake: why?");
  expect(printed).toContain("What I learned");
  expect(printed).toContain("Fake gist");

  // The topic page: Save notes gives a revision sheet of every note in the topic.
  await page.goto("/");
  await page.getByRole("button", { name: /^Topics/ }).first().click();
  await page.getByRole("button", { name: `Topic: Sheet${stamp}`, exact: true }).click();
  const acts = page.locator(".t-acts");
  await acts.getByRole("button", { name: "Save notes" }).click();
  const md = await pick(page, acts, /^Markdown/);
  expect(md.suggestedFilename()).toBe(`Revision sheet ${`Sheet${stamp}`}.md`);
  const text = readFileSync((await md.path())!, "utf8");
  expect(text).toContain("## Fake: why? [topic:Sheet");
  expect(text).toContain(`From: pdf chat ${stamp}`);
  expect(text).toContain("*Gist*");
});
