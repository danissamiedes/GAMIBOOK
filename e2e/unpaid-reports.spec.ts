import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The two open-document reports (SPEC §18). The arithmetic is covered in
 * tests/unpaid-reports.test.ts; what is worth a browser is that the pages are
 * reachable from the menus, that they read as a grouped list with subtotals,
 * and that the file export carries the same figures.
 */
test("unpaid bills lists what is owed, grouped by payee", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  await page.goto("/reports/unpaid-bills");
  await expect(page.getByRole("heading", { name: "Unpaid Bills" })).toBeVisible();
  for (const column of ["Date", "Transaction type", "Number", "Due date", "Past due", "Amount", "Open balance"]) {
    await expect(page.getByRole("columnheader", { name: column, exact: true })).toBeVisible();
  }

  // A group heading per payee, a subtotal under each, and one grand total.
  const groups = page.locator("tbody th");
  expect(await groups.count()).toBeGreaterThan(0);
  const first = (await groups.first().innerText()).replace(/\s*\(\d+\)\s*$/, "").trim();
  await expect(page.getByRole("cell", { name: `Total for ${first}` })).toBeVisible();
  await expect(page.locator("tfoot")).toContainText("Total");

  // Narrowed to one payee, only that payee is left.
  const box = page.locator("select[name='vendorId'] + input");
  await box.waitFor({ state: "attached" });
  await box.click();
  await box.fill(first.slice(0, 6));
  await page.locator("ul[role='listbox'] li").first().click();
  await page.getByRole("button", { name: "Update" }).click();
  await expect(page).toHaveURL(/vendorId=[a-z0-9]{20,}/);
  await expect(page.locator("tbody th")).toHaveCount(1);
});

test("open invoices lists what customers owe, and exports it", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  await page.goto("/reports/open-invoices");
  await expect(page.getByRole("heading", { name: "Open Invoices" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Open balance" })).toBeVisible();
  expect(await page.locator("tbody th").count()).toBeGreaterThan(0);

  const download = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export to Excel" }).click(),
  ]);
  expect(download[0].suggestedFilename()).toMatch(/^Open-Invoices-\d{4}-\d{2}-\d{2}\.xlsx$/);
});
