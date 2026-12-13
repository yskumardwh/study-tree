import { expect, test } from "@playwright/test";

// Backup (13 Dec). The test server keeps data in memory, so backups are off there; the saving itself is tested in the API tests.
// Here the server's answers are stood in for, to check what the sidebar shows.

test("backups off: the sidebar says so", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Backups are off (BACKUP_DIR in .env).")).toBeVisible();
});

test("Back up now and Save chats as Markdown show where things went; a failure says what to do", async ({ page }) => {
  const dir = "C:\\Users\\me\\OneDrive\\study-tree-backups";
  await page.route("**/api/backup", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { enabled: true, dir, last: null } })
      : route.fulfill({ json: { backup: { file: "study-tree-2026-12-13-1840.tar.gz", at: "2026-12-13T13:10:00.000Z" }, dir } }));
  await page.route("**/api/export/markdown", (route) =>
    route.fulfill({ json: { folder: `${dir}\\study-tree-markdown-2026-12-13-1841`, chats: 3 } }));
  await page.goto("/");
  const box = page.getByRole("region", { name: "Backup" });
  await expect(box).toContainText("No backup yet");
  await box.getByRole("button", { name: "Back up now" }).click();
  await expect(box.getByRole("status")).toHaveText(`Backed up to ${dir}`);
  await expect(box).toContainText(/Last backup: 13 Dec/);
  await box.getByRole("button", { name: "Save chats as Markdown" }).click();
  await expect(box.getByRole("status")).toHaveText(`Saved 3 chats as Markdown in ${dir}\\study-tree-markdown-2026-12-13-1841`);

  await page.unroute("**/api/backup");
  await page.route("**/api/backup", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { enabled: true, dir, last: null } })
      : route.fulfill({ status: 500, json: { error: `The backup could not be saved in ${dir}. Check that the folder exists and the disk has space.` } }));
  await box.getByRole("button", { name: "Back up now" }).click();
  await expect(box.getByRole("status")).toContainText("Check that the folder exists");
  await expect(box.getByRole("status")).toHaveClass(/bad/);
});
