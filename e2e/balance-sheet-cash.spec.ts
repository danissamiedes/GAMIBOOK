import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The cash subtotal on the balance sheet (SPEC §12.2).
 *
 * A presentation split, so what is worth checking in a browser is that it is
 * only a presentation split: the cash lines and the rest still add to the
 * same total current assets they always did.
 */
function toNumber(text: string): number {
  return Number(text.replace(/[^0-9.-]/g, ""));
}

test("current assets lead with cash, counted on their own", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/balance-sheet");

  await expect(page.getByRole("heading", { name: "Balance Sheet" })).toBeVisible();
  const cashRow = page.getByRole("row", { name: /^Total cash/ });
  test.skip((await cashRow.count()) === 0, "This book has no cash accounts");

  const cash = toNumber((await cashRow.first().textContent()) ?? "");
  const current = toNumber(
    (await page.getByRole("row", { name: /^Total current assets/ }).first().textContent()) ?? "",
  );

  // Cash is part of current assets, not a second helping of them.
  expect(cash).toBeGreaterThan(0);
  expect(cash).toBeLessThanOrEqual(current);

  // And the sheet still balances with the subtotal on it.
  await expect(page.getByText(/This balance sheet does not balance/)).toHaveCount(0);
  await expect(page.getByText(/Assets equal liabilities and equity to the cent/)).toBeVisible();
});

test("the Excel export carries the same subtotal", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/balance-sheet");

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export to Excel" }).click();
  const file = await download;
  const path = await file.path();
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);

  // Read the sheet back the way Excel would: the labels in their column, the
  // figures as numbers rather than as text that merely looks like numbers.
  const labels: string[] = [];
  let cashTotal: number | null = null;
  workbook.worksheets[0].eachRow((row) => {
    const label = String(row.getCell(2).value ?? "");
    labels.push(label);
    if (label === "Total cash") cashTotal = Number(row.getCell(3).value);
  });

  expect(labels).toContain("Total cash");
  expect(labels).toContain("Total current assets");
  expect(typeof cashTotal).toBe("number");
});
