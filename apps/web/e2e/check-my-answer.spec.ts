import { expect, test, type Page } from "@playwright/test";
import { makePdf } from "../../api/src/testPdf.ts";
import { FIXTURE_PAGES, FIXTURE_REVIEW } from "../../api/src/searchFixture.ts";

/**
 * R2 Check my answer (19 Dec 2026): the switch, the answer box, the steps and the card. The switch is shared by every
 * test on the one test server, so this test never really turns it on: the switch's reply and the check's stream are
 * stood in for here. The check itself is tested on the server (check-my-answer.test.ts, my-answer.test.ts).
 */

const ANSWER = "The sinoatrial node is the natural pacemaker. The heart rate is set by the bundle of His. Pacemaker cells were found in 1907.";

async function standIn(page: Page) {
  let on = false;
  await page.route("**/api/check-my-answer", async (route) => {
    if (route.request().method() === "PUT") on = (route.request().postDataJSON() as { on: boolean }).on;
    await route.fulfill({ json: { on } });
  });
  // The check's stream: the steps, then the reply with its card, as the server sends them.
  await page.route("**/api/threads/*/check-answer", async (route) => {
    const threadId = route.request().url().split("/api/threads/")[1]!.split("/")[0]!;
    const body = route.request().postDataJSON() as { myAnswer: { question: string; answer: string } };
    const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string }[] };
    let chat: { conversation: object; mainThread: { id: string } } | null = null;
    for (const c of list.conversations) {
      const got = (await (await page.request.get(`/api/conversations/${c.id}`)).json()) as { conversation: object; mainThread: { id: string } };
      if (got.mainThread.id === threadId) chat = got;
    }
    const at = new Date().toISOString();
    const base = { threadId, model: null, inputTokens: null, outputTokens: null, personaId: null, createdAt: at };
    const page2 = (n: number) => ({ label: `Heart PDF p. ${n}`, materialId: "m", pdfPage: n });
    const result = {
      version: "v2", status: "done", question: body.myAnswer.question, unchecked: 0, ms: 9000,
      usage: { model: "fake-fast", inputTokens: 10, outputTokens: 10 },
      claims: [
        { n: 1, quote: "The sinoatrial node is the natural pacemaker.", claim: "x", verdict: "supported", reason: "Page 2 says so.", page: page2(2), bookWords: "The sinoatrial node in the wall of the right atrium is the natural pacemaker." },
        { n: 2, quote: "The heart rate is set by the bundle of His.", claim: "x", verdict: "contradicts", reason: "Page 2 says the sinoatrial node sets the rate.", page: page2(2), bookWords: "This autorhythmicity sets the heart rate of about 70 to 80 beats a minute." },
        { n: 3, quote: "Pacemaker cells were found in 1907.", claim: "x", verdict: "not in book", reason: "The pages don't say when.", page: null, bookWords: "" },
      ],
      shape: ["You start with a clear definition.", "Add a conclusion."],
      readAgain: [page2(2)],
    };
    const events = [
      { type: "user", message: { ...base, id: "u-ma", role: "user", content: `Check my answer: ${body.myAnswer.question}\n\n${body.myAnswer.answer}`, status: "complete", contextInfo: null }, thread: chat!.mainThread },
      { type: "step", text: "Found 3 points in your answer" },
      { type: "step", text: "Finding your points in the book… 3 of 3" },
      {
        type: "done", conversation: chat!.conversation,
        message: {
          ...base, id: "a-ma", role: "assistant", status: "complete",
          content: "Checked 3 points against your books: 1 supported, 1 not in your book, 1 contradict your book.",
          contextInfo: { personaId: "tutor", personaName: "Tutor", aboutYou: false, goal: false, messageIds: [], levels: [], broughtNoteIds: [], window: 0, myAnswer: result },
        },
      },
    ];
    await route.fulfill({ contentType: "text/event-stream", body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") });
  });
}

test("Check my answer: switched on in My books, an answer written in a topic chat, each point shown with its page", async ({ page }) => {
  await standIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Answer physiology");
  await page.getByRole("button", { name: "Add subject" }).click();
  const subject = page.getByRole("region", { name: "Answer physiology", exact: true });
  await subject.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: makePdf([...FIXTURE_PAGES, ...FIXTURE_REVIEW]) });
  await page.getByRole("button", { name: "Add book" }).click();
  await expect(subject.getByText(/15 pages read/)).toBeVisible({ timeout: 15_000 });
  await subject.getByRole("button", { name: "+ Add the syllabus" }).click();
  await page.getByLabel("Syllabus text").fill("Unit 1 The heart\nThe conduction system");
  await page.getByRole("button", { name: "Make topics" }).click();

  // The switch: off at first.
  const panel = page.getByRole("region", { name: "Check my answer" });
  await expect(panel.getByRole("checkbox", { name: "On" })).not.toBeChecked();
  await panel.getByRole("checkbox", { name: "On" }).click();
  await expect(panel.getByRole("checkbox", { name: "On" })).toBeChecked();

  await subject.getByRole("button", { name: "Teach me The conduction system" }).click();
  const main = page.getByRole("main");
  await expect(main.getByRole("article", { name: "Answer" }).last()).toContainText("From your books");

  await page.getByRole("button", { name: "Write an answer" }).click();
  const box = page.getByRole("dialog", { name: "Write an answer" });
  await expect(box.getByRole("textbox", { name: "Question" })).toHaveValue("Explain the conduction system.");
  await expect(box.getByRole("button", { name: "Check my answer" })).toBeDisabled();
  await box.getByRole("textbox", { name: "Your answer" }).fill(ANSWER);
  await expect(box).toContainText("23 words");
  await page.screenshot({ path: "test-results/check-my-answer-box.png", fullPage: true });
  await box.getByRole("button", { name: "Check my answer" }).click();
  await expect(box).toHaveCount(0);

  const card = main.getByRole("region", { name: "Your answer, checked against your books" });
  await expect(card).toContainText("1 supported");
  await expect(card).toContainText("1 contradicts your book");
  await expect(card).toContainText("1 not in your book");
  // A point opens to show why, the book's words and the page.
  const red = card.getByRole("listitem").filter({ hasText: "bundle of His" });
  await expect(red).toContainText("Contradicts your book");
  await red.getByText("The heart rate is set by the bundle of His.").click();
  await expect(red).toContainText("Page 2 says the sinoatrial node sets the rate.");
  await expect(red.getByRole("link", { name: "Heart PDF p. 2" })).toHaveAttribute("href", /\/file#page=2$/);
  await expect(card).toContainText("The shape of your answer");
  await expect(card).toContainText("Add a conclusion.");
  await expect(card.getByText("Read again")).toBeVisible();
  await expect(card).toContainText("This is not a mark");
  // A check reply has no "Explain more simply" or Answer again: you check again by writing the answer again.
  const reply = main.getByRole("article", { name: "Answer" }).last();
  await expect(reply.getByRole("button", { name: "Explain more simply" })).toHaveCount(0);
  await expect(reply.getByRole("button", { name: /Answer again/ })).toHaveCount(0);
  await page.screenshot({ path: "test-results/check-my-answer-card.png", fullPage: true });
});
