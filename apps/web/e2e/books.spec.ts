import { expect, test } from "@playwright/test";
import { makePdf, sampleBook } from "../../api/src/testPdf.ts";

/**
 * Phase 1a slice 1 (16 Dec): My books. Subjects, adding a book with a page range, the pages read, the book's own
 * page numbers, opening a page, fixing page numbers, a scanned book, and removing. The PDFs are made in code.
 */
test("My books: add subjects and a book, see its pages, open a page, fix page numbers, remove", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await expect(page.getByRole("heading", { name: "My books", level: 1 })).toBeVisible();
  await expect(page.getByText("No subjects yet.")).toBeVisible();

  // A subject for university exams.
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  const form = page.getByRole("form", { name: "Add a subject" });
  await form.getByRole("textbox", { name: "Subject", exact: true }).fill("Physiology");
  await form.getByLabel("Exam name").fill("First MBBS");
  await form.getByRole("button", { name: "Add subject" }).click();
  const physiology = page.getByRole("region", { name: "Physiology", exact: true });
  await expect(physiology.getByText("University exams: First MBBS")).toBeVisible();

  // A second subject: several are allowed (B1).
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  const second = page.getByRole("form", { name: "Add a subject" });
  await second.getByRole("textbox", { name: "Subject", exact: true }).fill("Engineering Mathematics");
  await second.getByLabel("Competitive exam (multiple choice)").check();
  await second.getByLabel("This subject has numerical problems to solve").check();
  await second.getByRole("button", { name: "Add subject" }).click();
  await expect(page.getByRole("region", { name: "Engineering Mathematics" }).getByText("Competitive exam. Numerical problems")).toBeVisible();

  // A book, only some of its pages (B2).
  await physiology.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  const bookForm = page.getByRole("form", { name: "Add a book to Physiology" });
  await bookForm.getByLabel("PDF file").setInputFiles({ name: "Heart.pdf", mimeType: "application/pdf", buffer: sampleBook() });
  await expect(bookForm.getByLabel("Book name")).toHaveValue("Heart");
  await bookForm.getByLabel("Only some pages, such as one chapter").check();
  await bookForm.getByLabel("From PDF page").fill("3");
  await bookForm.getByLabel("to", { exact: true }).fill("8");
  await bookForm.getByRole("button", { name: "Add book" }).click();

  const book = physiology.getByRole("listitem", { name: "Heart" });
  await expect(book.getByText("6 pages read (PDF pages 3 to 8). PDF page 3 is the book's page 1.")).toBeVisible({ timeout: 15_000 });
  await expect(book.getByText("1 page of review questions and key terms is kept apart")).toBeVisible();

  // The pages, with the book's own numbers; each opens the PDF at that page.
  await book.getByRole("button", { name: "Pages" }).click();
  const list = book.getByRole("list", { name: "Pages of Heart" });
  const first = list.getByRole("link", { name: "Page 1 (PDF page 3)" });
  await expect(first).toBeVisible();
  const href = await first.getAttribute("href");
  expect(href).toMatch(/^\/api\/materials\/[0-9a-f-]{36}\/file#page=3$/);
  await expect(list.getByRole("listitem").filter({ hasText: "Page 6 (PDF page 8)" }).getByText("Review and practice")).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: "Page 2 (PDF page 4)" }).getByText("Review and practice")).toHaveCount(0);
  const pdf = await page.request.get(href!.replace(/#.*/, ""));
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

  await page.screenshot({ path: "test-results/books.png", fullPage: true });

  // Open the book at the book's page 4: that is PDF page 6. The address is recorded rather than opened, because a
  // headless browser may download a PDF instead of showing it; the viewer itself is checked by hand.
  await page.evaluate(() => {
    window.open = ((url?: string | URL) => {
      (window as unknown as { opened: string }).opened = String(url);
      return null;
    }) as typeof window.open;
  });
  await book.getByLabel("Open the book at page").fill("4");
  await book.getByRole("button", { name: "Open", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { opened: string }).opened)).toMatch(/^\/api\/materials\/[0-9a-f-]{36}\/file#page=6$/);

  // Fix the page numbers: PDF page 3 is the book's page 101.
  await book.getByRole("button", { name: "Fix page numbers" }).click();
  const fix = book.getByRole("form", { name: "Fix page numbers" });
  await fix.getByLabel("PDF page").fill("3");
  await fix.getByLabel("is the book's page").fill("101");
  await fix.getByRole("button", { name: "Save" }).click();
  await expect(book.getByText("PDF page 3 is the book's page 101 (set by you).")).toBeVisible();
  await book.getByRole("button", { name: "Pages" }).click();
  await expect(list.getByRole("link", { name: "Page 101 (PDF page 3)" })).toBeVisible();

  // A scanned book: kept, with a clear message, nothing billed.
  await physiology.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  await page.getByRole("form", { name: "Add a book to Physiology" }).getByLabel("PDF file").setInputFiles({
    name: "Scan.pdf", mimeType: "application/pdf", buffer: makePdf([[], [], []]),
  });
  await page.getByRole("form", { name: "Add a book to Physiology" }).getByRole("button", { name: "Add book" }).click();
  const scan = physiology.getByRole("listitem", { name: "Scan" });
  await expect(scan.getByText(/This looks like a scanned book/)).toBeVisible({ timeout: 15_000 });
  await expect(scan.getByRole("button", { name: "Pages" })).toHaveCount(0);

  // Remove the scan, then the whole Engineering Mathematics subject.
  await scan.getByRole("button", { name: "Remove" }).click();
  await scan.getByRole("group", { name: "Remove Scan" }).getByRole("button", { name: "Remove" }).click();
  await expect(physiology.getByRole("listitem", { name: "Scan" })).toHaveCount(0);
  const maths = page.getByRole("region", { name: "Engineering Mathematics" });
  await maths.getByRole("button", { name: "Remove subject" }).click();
  await maths.getByRole("group", { name: "Remove Engineering Mathematics" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("region", { name: "Engineering Mathematics" })).toHaveCount(0);
  await expect(physiology).toBeVisible();
});

test("My books: a file that is not a PDF is refused with a clear message", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "My books" }).click();
  await page.getByRole("button", { name: "+ Add a subject" }).click();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("History");
  await page.getByRole("button", { name: "Add subject" }).click();
  const history = page.getByRole("region", { name: "History" });
  await history.getByRole("button", { name: "+ Add a book (PDF)" }).click();
  const form = page.getByRole("form", { name: "Add a book to History" });
  await form.getByLabel("PDF file").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("plain notes, not a PDF") });
  await form.getByRole("button", { name: "Add book" }).click();
  await expect(form.getByRole("alert")).toHaveText("This file is not a PDF. Choose a PDF of the book.");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(history.getByText("No books yet.")).toBeVisible();
});
