import { expect, test, type Page, type Route } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * R5 Connect the ideas (20 Dec 2026): the switch, the topic's button, making the map, linking ideas (by the form and
 * by clicking the map), the three colours, a missed link, removing a link and the cards. The switch is shared by
 * every test on the one test server, so the map's routes are stood in for here, as in check-my-answer.spec.ts; the
 * real routes and checks are tested on the server (map.test.ts, subject-map.test.ts).
 */

const PAGE = { label: "Heart PDF p. 2", materialId: "m", pdfPage: 2 };
const IDEAS = [
  { id: "i1", name: "Sinoatrial node", meaning: "The heart's natural pacemaker.", page: PAGE },
  { id: "i2", name: "Heart rate", meaning: "Beats a minute.", page: PAGE },
  { id: "i3", name: "Atrioventricular node", meaning: "Delays the signal.", page: PAGE },
  { id: "i4", name: "Bundle of His", meaning: "Carries the signal to the ventricles.", page: PAGE },
];
const VERDICTS: Record<string, string> = { decreases: "contradicts", "contrasts with": "not in book" };

async function standIn(page: Page) {
  let on = false;
  let made = false;
  let hidden = 1;
  let n = 0;
  const links: Record<string, unknown>[] = [];
  const name = (id: string) => IDEAS.find((i) => i.id === id)!.name;
  const map = () => (made ? { topicId: "t", title: "The conduction system", ideas: IDEAS, links, hidden, usage: null } : null);
  const reply = (route: Route) => route.fulfill({ json: { map: map() } });

  await page.route("**/api/subject-map", async (route) => {
    if (route.request().method() === "PUT") on = (route.request().postDataJSON() as { on: boolean }).on;
    await route.fulfill({ json: { on } });
  });
  await page.route("**/api/topics/*/map", async (route) => {
    if (route.request().method() === "POST") made = true;
    await reply(route);
  });
  await page.route("**/api/topics/*/map/links", async (route) => {
    const b = route.request().postDataJSON() as { fromId: string; type: string; toId: string };
    const verdict = VERDICTS[b.type] ?? "supported";
    links.push({
      id: `l${++n}`, fromId: b.fromId, toId: b.toId, type: b.type, by: "you", verdict,
      reason: verdict === "supported" ? "Page 2 says so." : verdict === "contradicts" ? "Page 2 says the opposite." : "The pages don't say.",
      bookWords: verdict === "not in book" ? "" : "The sinoatrial node sets the heart rate.",
      page: verdict === "not in book" ? null : PAGE,
      card: verdict === "supported" ? { question: `How does ${name(b.fromId).toLowerCase()} affect ${name(b.toId).toLowerCase()}?`, answer: `${name(b.fromId)} ${b.type} ${name(b.toId).toLowerCase()}.` } : null,
    });
    await reply(route);
  });
  await page.route("**/api/map-links/*", async (route) => {
    const id = route.request().url().split("/api/map-links/")[1];
    links.splice(links.findIndex((l) => l.id === id), 1);
    await reply(route);
  });
  await page.route("**/api/topics/*/map/reveal", async (route) => {
    hidden = 0;
    links.push({ id: "b1", fromId: "i3", toId: "i4", type: "leads to", by: "book", verdict: "supported", reason: "", bookWords: "The AV node passes the signal to the bundle of His.", page: PAGE, card: { question: "How does atrioventricular node affect bundle of His?", answer: "Atrioventricular node leads to bundle of His." } });
    await reply(route);
  });
}

test("Connect the ideas: switched on, the topic's ideas found, links checked in three colours, cards", async ({ page }) => {
  await standIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Conduction map");
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Conduction map", exact: true });
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]) });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });
  await subject.getByRole("button", { name: "+ Add the syllabus" }).click();
  await page.getByLabel("Syllabus text").fill("Unit 1 The heart\nThe conduction system");
  await page.getByRole("button", { name: "Make topics" }).click();
  await subject.getByRole("button", { name: "Link topics to pages" }).click();
  await subject.getByRole("group", { name: "Link topics to pages" }).getByRole("button", { name: "Link topics" }).click();
  const topic = subject.getByRole("listitem", { name: "The conduction system" });
  await expect(topic.getByRole("link").first()).toBeVisible();

  // Off at first: no button on the topic. Switched on in My books, the button appears.
  const connect = topic.getByRole("button", { name: "Connect the ideas of The conduction system" });
  await expect(connect).toHaveCount(0);
  const panel = page.getByRole("region", { name: "Connect the ideas" });
  await expect(panel).toContainText("about 5 cents");
  await panel.getByRole("checkbox", { name: "On" }).click();
  await expect(connect).toBeVisible();

  // No map yet: one click finds the main ideas.
  await connect.click();
  const dialog = page.getByRole("dialog", { name: "Connect the ideas: The conduction system" });
  await expect(dialog).toContainText("Claude Sonnet, about 5 cents, once for this topic.");
  await dialog.getByRole("button", { name: "Find the main ideas" }).click();
  await expect(dialog.getByRole("img", { name: /Map of 4 ideas and 0 links/ })).toBeVisible();
  const drawing = dialog.locator("svg.map-svg");
  const idea = (name: string) => drawing.locator("g.map-idea").filter({ hasText: name });
  await expect(drawing).toContainText("Sinoatrial node");

  // A link by the form: green, and it becomes a card.
  await dialog.getByRole("combobox", { name: "First idea" }).selectOption({ label: "Sinoatrial node" });
  await dialog.getByRole("combobox", { name: "How they are linked" }).selectOption("increases");
  await dialog.getByRole("combobox", { name: "Second idea" }).selectOption({ label: "Heart rate" });
  await dialog.getByRole("button", { name: "Link and check" }).click();
  const green = dialog.getByRole("listitem").filter({ hasText: "Sinoatrial node increases Heart rate" });
  await expect(green).toContainText("Supported");
  await green.getByText("Sinoatrial node increases Heart rate").click();
  await expect(green.locator("blockquote")).toHaveText("The sinoatrial node sets the heart rate.");
  await expect(green.getByRole("link", { name: "Heart PDF p. 2" })).toHaveAttribute("href", /\/file#page=2$/);

  // A link by clicking two ideas on the map: red.
  await idea("Heart rate").click();
  await idea("Atrioventricular node").click();
  await expect(idea("Atrioventricular node")).toHaveClass(/picked/);
  await expect(dialog.getByRole("combobox", { name: "First idea" })).toHaveValue("i2");
  await expect(dialog.getByRole("combobox", { name: "Second idea" })).toHaveValue("i3");
  await dialog.getByRole("combobox", { name: "How they are linked" }).selectOption("decreases");
  await dialog.getByRole("button", { name: "Link and check" }).click();
  await expect(dialog.getByRole("listitem").filter({ hasText: "Heart rate decreases Atrioventricular node" })).toContainText("Contradicts your book");

  // Grey: the book doesn't say.
  await dialog.getByRole("combobox", { name: "First idea" }).selectOption({ label: "Bundle of His" });
  await dialog.getByRole("combobox", { name: "How they are linked" }).selectOption("contrasts with");
  await dialog.getByRole("combobox", { name: "Second idea" }).selectOption({ label: "Heart rate" });
  await dialog.getByRole("button", { name: "Link and check" }).click();
  await expect(dialog.getByRole("listitem").filter({ hasText: "Bundle of His contrasts with Heart rate" })).toContainText("Not in your book");
  await expect(dialog.getByRole("img", { name: /Map of 4 ideas and 3 links/ })).toBeVisible();

  // A missed link from the book, then none left.
  await dialog.getByRole("button", { name: "Show a link I missed (1 left)" }).click();
  await expect(dialog.getByRole("listitem").filter({ hasText: "Atrioventricular node leads to Bundle of His" })).toContainText("From the book");
  await expect(dialog.getByRole("button", { name: "No links left that you missed" })).toBeDisabled();

  // Removing the red link.
  const red = dialog.getByRole("listitem").filter({ hasText: "Heart rate decreases Atrioventricular node" });
  await red.getByText("Heart rate decreases Atrioventricular node").click();
  await red.getByRole("button", { name: "Remove this link" }).click();
  await expect(red).toHaveCount(0);

  // Cards: the green links; the answer shows on a click.
  await expect(dialog.getByRole("heading", { name: "Revision cards (2)" })).toBeVisible();
  const card = dialog.getByRole("button", { name: /How does sinoatrial node affect heart rate\?/ });
  await expect(card).toContainText("Click to see the answer");
  await card.click();
  await expect(card).toContainText("Sinoatrial node increases heart rate.");
  await page.screenshot({ path: "test-results/subject-map.png", fullPage: true });

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});
