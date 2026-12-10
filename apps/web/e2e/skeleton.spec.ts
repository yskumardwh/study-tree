import { expect, test } from "@playwright/test";

test("the app loads and reaches the local server", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Study tree" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Server: ok (fake provider)");
});
