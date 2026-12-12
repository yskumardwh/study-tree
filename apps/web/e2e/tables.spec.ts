import { expect, test } from "@playwright/test";

// Tables that match the other answer blocks (12 Dec).
test("tables span the text column; an X vs Y table colours its compared columns, a normal one doesn't", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Your message" }).fill(`compare [vs-table] ${Date.now()}`);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  const answer = main.getByRole("article", { name: "Answer" }).last();
  await expect(answer.locator("[data-highlightable]")).toHaveCount(1);
  await expect(answer.getByRole("table")).toHaveCount(2);

  // Full width: the card is as wide as the answer's text.
  const widths = await answer.evaluate((el) => {
    const text = el.querySelector("[data-highlightable]")!.getBoundingClientRect().width;
    return [...el.querySelectorAll(".table-wrap")].map((w) => Math.round((w.getBoundingClientRect().width / text) * 100));
  });
  expect(widths.every((w) => w >= 98)).toBe(true);

  const heads = (i: number) =>
    answer.getByRole("table").nth(i).evaluate((t) => [...t.querySelectorAll("thead th")].map((th) => getComputedStyle(th).backgroundColor));
  // X vs Y: the empty corner stays white, RAG is teal, Fine-tuning is amber (the picture block's colours).
  expect(await heads(0)).toEqual(["rgb(255, 255, 255)", "rgb(225, 240, 235)", "rgb(251, 238, 221)"]);
  // A normal table: one calm band.
  expect(await heads(1)).toEqual(["rgb(238, 244, 242)", "rgb(238, 244, 242)"]);
});
