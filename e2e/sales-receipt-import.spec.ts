import { expect, test } from "@playwright/test";
import ExcelJS from "exceljs";
import { signIn } from "./helpers";

/**
 * A month of sales receipts, imported (SPEC §8.3).
 *
 * The consultant bill import's journey turned around: income rather than cost,
 * a customer rather than a payee, and a second question — where the money was
 * deposited — in place of the due date. What this is really checking is that
 * each row comes out the other side as a numbered sale that owes nothing.
 *
 * The categories, names and the file carry a stamp because the import
 * deliberately remembers a mapping and warns about a file it has already
 * taken: a second run against the same database must look like a new sheet.
 */
const stamp = Date.now().toString(36).toUpperCase();
const CATEGORIES = [`Counter sales ${stamp}`, `Delivery fee ${stamp}`];
const CUSTOMER = `WALK-IN ${stamp}`;
const ROWS = [
  ["8/4/2025", `OR-001-${stamp}`, CUSTOMER, `Two sacks ${stamp}`, "1,200.00", CATEGORIES[0], ""],
  ["8/18/2025", `OR-002-${stamp}`, CUSTOMER, `Delivery ${stamp}`, "350.00", CATEGORIES[1], ""],
];

async function sheetBytes(): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("RECEIPTS");
  sheet.addRow(["DATE", "NUM", "CUSTOMER", "DESCRIPTION", "AMOUNT", "ACCOUNT", "LINK TO FILE"]);
  for (const row of ROWS) sheet.addRow(row);
  return Buffer.from(await book.xlsx.writeBuffer());
}

test("a spreadsheet of sales receipts is mapped once and imported as paid sales", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  await page.goto("/sales-receipts/import");
  await expect(page.getByRole("heading", { name: "Import sales receipts" })).toBeVisible();
  // The company this will land in is named before anything is uploaded.
  await expect(page.getByText(/will be recorded in/)).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({
    name: `RECEIPTS AUGUST ${stamp}.xlsx`,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await sheetBytes(),
  });
  await page.getByRole("button", { name: "Upload and check" }).click();

  // ---- The preview ----------------------------------------------------
  await expect(page).toHaveURL(/\/sales-receipts\/import\/[a-z0-9]{20,}$/, { timeout: 20000 });
  await expect(page.getByText(`Two sacks ${stamp}`).first()).toBeVisible();
  await expect(page.getByText(CATEGORIES[0], { exact: true }).first()).toBeVisible();

  // Both rows count as about-to-import, but nothing posts until the
  // categories have income accounts.
  const importButton = page.getByRole("button", { name: /^Import \d+ sale/ });
  await expect(importButton).toHaveText(/^Import 2 sales/);
  await expect(importButton).toBeDisabled();
  await expect(page.getByText(/Map 2 more categories first/)).toBeVisible();

  // The unfamiliar name is listed and already ticked: a walk-in is a fact
  // about the sale, not a decision to weigh.
  await expect(page.getByText(`${CUSTOMER} (2)`)).toBeVisible();
  await expect(page.locator('main input[type="checkbox"]')).toBeChecked();

  // Map each category. The deposit and method selects come after the
  // categories, so the first two are the ones being mapped.
  const selects = page.locator("main select");
  for (let index = 0; index < CATEGORIES.length; index++) {
    await selects.nth(index).selectOption({ label: "4000 — Consulting Income" });
  }
  // Where the money landed is already answered with a guess, so the button is
  // ready as soon as the categories are mapped.
  await expect(importButton).toBeEnabled();
  await importButton.click();

  // The panel's own progress gives way to the batch's standing state once the
  // page refreshes, so wait for the banner that stays.
  await expect(page.getByText(/2 sales recorded/)).toBeVisible({ timeout: 60000 });

  // ---- And they are real sales, numbered and settled -------------------
  //
  // Read back from Sales by customer, which is the whole reason a receipt is
  // posted as an invoice rather than as a journal entry: that report reads
  // invoices, and a bare posting would be invisible in it.
  await page.goto("/reports/sales-by-customer?from=2025-08-01&to=2025-08-31");
  const saleRow = page.locator("tbody tr").filter({ hasText: CUSTOMER }).first();
  await expect(saleRow).toBeVisible();
  // Two sales, 1,550.00 between them, and nothing left owing.
  await expect(saleRow).toContainText("1,550.00");
  await expect(saleRow).toContainText("0.00");

  // The customer the sheet named exists now, created once for both rows.
  await page.goto("/customers");
  await expect(page.getByText(CUSTOMER).first()).toBeVisible();
});
