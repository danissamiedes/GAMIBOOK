import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Copying a posted entry into a new, unposted one (SPEC §4.2).
 *
 * The thing worth proving in a browser is the bit that is easy to get wrong
 * and impossible to see from the server: that the copy arrives in the form
 * already filled in, that editing it changes only the copy, and that the
 * original is still exactly where it was afterwards.
 */
const stamp = Date.now().toString(36).toUpperCase();
const DEBIT_ACCOUNT = "6100 — Supplies Expense";
const CREDIT_ACCOUNT = "1010 — Cash on Hand";

/** mm/dd/yyyy, the way the app writes a date a person reads. */
function todayDisplayed(): string {
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  return `${month}/${day}/${now.getUTCFullYear()}`;
}

test("an entry is copied, revised and posted without touching the original", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  // ---- The entry being copied -----------------------------------------
  await page.goto("/journal/new");
  await page.locator('[name="memo"]').fill(`Monthly accrual ${stamp}`);
  await page.locator('[name="line-0-accountId"]').selectOption({ label: DEBIT_ACCOUNT });
  await page.locator('[name="line-0-description"]').fill(`Rent accrual ${stamp}`);
  await page.locator('[name="line-0-debit"]').fill("1500.00");
  await page.locator('[name="line-1-accountId"]').selectOption({ label: CREDIT_ACCOUNT });
  await page.locator('[name="line-1-description"]').fill(`Rent accrual ${stamp}`);
  await page.locator('[name="line-1-credit"]').fill("1500.00");
  await page.getByRole("button", { name: "Post entry" }).click();

  await expect(page).toHaveURL(/\/journal\/[a-z0-9]{20,}$/, { timeout: 20000 });
  const originalUrl = page.url();
  const originalNumber = (await page
    .getByRole("heading", { name: /^Journal entry / })
    .textContent())!
    .replace("Journal entry ", "")
    .trim();

  // ---- Copied, not posted ---------------------------------------------
  await page.getByRole("link", { name: "Copy to a new entry" }).click();
  await expect(page).toHaveURL(/\/journal\/new\?copy=/);
  await expect(page.getByText(/nothing is posted until you press Post entry/)).toBeVisible();

  // Everything that made the original is already in the form.
  await expect(page.locator('[name="memo"]')).toHaveValue(`Monthly accrual ${stamp}`);
  await expect(page.locator('[name="line-0-description"]')).toHaveValue(`Rent accrual ${stamp}`);
  await expect(page.locator('[name="line-0-debit"]')).toHaveValue("1500.00");
  await expect(page.locator('[name="line-1-credit"]')).toHaveValue("1500.00");
  await expect(page.locator('[name="line-0-accountId"]')).toHaveValue(/.+/);
  // Dated today rather than inheriting the original's date.
  const todayIso = new Date().toISOString().slice(0, 10);
  await expect(page.locator('[name="date"]')).toHaveValue(todayIso);

  // ---- Revised before saving ------------------------------------------
  await page.locator('[name="memo"]').fill(`Monthly accrual ${stamp} revised`);
  await page.locator('[name="line-0-debit"]').fill("1750.00");
  await page.locator('[name="line-1-credit"]').fill("1750.00");
  await page.getByRole("button", { name: "Post entry" }).click();

  await expect(page).toHaveURL(/\/journal\/[a-z0-9]{20,}$/, { timeout: 20000 });
  expect(page.url()).not.toBe(originalUrl);
  await expect(page.getByText(`Monthly accrual ${stamp} revised`)).toBeVisible();
  await expect(page.getByText("1,750.00").first()).toBeVisible();
  await expect(page.getByText(todayDisplayed(), { exact: false }).first()).toBeVisible();

  // ---- And the original is exactly as it was ---------------------------
  await page.goto(originalUrl);
  await expect(page.getByRole("heading", { name: `Journal entry ${originalNumber}` })).toBeVisible();
  await expect(page.getByText(`Monthly accrual ${stamp}`).first()).toBeVisible();
  await expect(page.getByText("1,500.00").first()).toBeVisible();
  // Copying is not a relationship the ledger records: no reversal, no link.
  await expect(page.getByText(/Reversed by entry/)).toHaveCount(0);
});

test("a line a manual entry cannot carry comes across without its account", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  // An invoice's own posting hits accounts receivable, which carries the
  // customer it is for. A manual entry has no column for that, so the line
  // cannot come across coded — and the form has to say so before the server
  // refuses it, not after.
  await page.goto("/journal");
  const invoiceRow = page.locator("tbody tr").filter({ hasText: /invoice/ }).first();
  test.skip((await invoiceRow.count()) === 0, "No document postings in this book");
  await invoiceRow.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/journal\/[a-z0-9]{20,}$/);

  await page.getByRole("link", { name: "Copy to a new entry" }).click();
  await expect(page.getByText(/came across without an account/)).toBeVisible();
  await expect(page.getByText(/a control account, which only a document can post to/)).toBeVisible();

  // The coding was dropped on the line that needed it — not on every line,
  // and not on the amounts, which are still there to work from.
  const selects = page.locator('select[name$="-accountId"]');
  const blank = await selects.evaluateAll(
    (nodes) => nodes.filter((node) => (node as HTMLSelectElement).value === "").length,
  );
  expect(blank).toBeGreaterThan(0);
  expect(blank).toBeLessThan(await selects.count());
  const amounts = page.locator('input[name$="-debit"], input[name$="-credit"]');
  const filled = await amounts.evaluateAll(
    (nodes) => nodes.filter((node) => (node as HTMLInputElement).value !== "").length,
  );
  expect(filled).toBeGreaterThan(0);
});
