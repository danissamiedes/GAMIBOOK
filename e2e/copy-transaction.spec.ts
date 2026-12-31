import { expect, test } from "@playwright/test";
import { pickParty, signIn } from "./helpers";

/**
 * Copying a document into a new, unrecorded one (SPEC §8.1, §8.2).
 *
 * What is worth proving in a browser is what cannot be seen from the server:
 * that the copy arrives filled in, that it is dated today rather than on the
 * original's date, and that saving it leaves the original exactly where it
 * was — two documents, not one edited twice.
 */
const stamp = Date.now().toString(36).toUpperCase();

/** mm/dd/yyyy, the way the app writes a date a person reads. */
function todayIso(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(
    now.getUTCDate(),
  ).padStart(2, "0")}`;
}

test("a bill is copied, revised and recorded without touching the original", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  // ---- The bill being copied -------------------------------------------
  await page.goto("/expenses/new?tab=bill");
  await page.locator("select[name='vendorId'] + input").waitFor({ state: "attached" });
  await pickParty(page);
  await page.getByLabel("Description").fill(`Copy source ${stamp}`);
  await page.getByLabel("Reference").fill(`COPY-${stamp}`);
  await page.locator("input[name='date']").fill("2019-05-06");
  await page.locator("input[name='line-0-description']").fill("Materials");
  await page.locator("input[name='line-0-amount']").fill("1400.00");
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);
  const original = page.url().split("?")[0];

  // ---- Copied ----------------------------------------------------------
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page).toHaveURL(/\/expenses\/new\?copy=[a-z0-9]{20,}/);
  await expect(page.getByRole("heading", { name: "Record a bill" })).toBeVisible();
  await expect(page.getByText(`Copied from COPY-${stamp}`)).toBeVisible();

  // Everything that makes it the same purchase came with it…
  await expect(page.getByLabel("Description")).toHaveValue(`Copy source ${stamp}`);
  await expect(page.locator("input[name='line-0-description']")).toHaveValue("Materials");
  await expect(page.locator("input[name='line-0-amount']")).toHaveValue("1400.00");
  // …and the date did not: a repeat belongs in the period you are in now.
  await expect(page.locator("input[name='date']")).toHaveValue(todayIso());

  await page.getByLabel("Reference").fill(`COPY2-${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("1500.00");
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);
  expect(page.url().split("?")[0]).not.toBe(original);
  await expect(page.getByText("PHP 1,500.00").first()).toBeVisible();

  // ---- The original is untouched ---------------------------------------
  await page.goto(original);
  await expect(page.getByRole("heading", { name: `Bill COPY-${stamp}` })).toBeVisible();
  await expect(page.getByText("PHP 1,400.00").first()).toBeVisible();
  await expect(page.getByText("05/06/2019").first()).toBeVisible();
});

test("an invoice is copied as a draft, numbered only when it is issued", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  await page.goto("/invoices/new");
  await page.locator("input[name='line-0-description']").fill(`Copy line ${stamp}`);
  await page.locator("input[name='line-0-quantity']").fill("2");
  await page.locator("input[name='line-0-rate']").fill("750");
  await page.locator("input[name='memo']").fill(`Copy memo ${stamp}`);
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\/[a-z0-9]{20,}/);
  const original = page.url().split("?")[0];

  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/new\?copy=[a-z0-9]{20,}/);
  await expect(page.locator("input[name='line-0-description']")).toHaveValue(`Copy line ${stamp}`);
  await expect(page.locator("input[name='line-0-rate']")).toHaveValue("750");
  await expect(page.locator("input[name='memo']")).toHaveValue(`Copy memo ${stamp}`);
  await expect(page.locator("input[name='issueDate']")).toHaveValue(todayIso());

  // Saved as a draft: a copy is a document of its own, and it takes a number
  // only when somebody issues it.
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(page).toHaveURL(/\/invoices\/[a-z0-9]{20,}/);
  expect(page.url().split("?")[0]).not.toBe(original);
  await expect(page.getByRole("button", { name: "Issue invoice" })).toBeVisible();
});

test("a sales receipt is copied with what was sold on it", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  await page.goto("/sales-receipts/new");
  await page.locator("input[name='line-0-description']").fill(`Counter sale ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("320.00");
  await page.getByLabel("Receipt number").fill(`OR-${stamp}`);
  await page.getByRole("button", { name: "Record receipt" }).click();
  await expect(page).toHaveURL(/\/(invoices|sales-receipts)\/[a-z0-9]{20,}/);
  const original = page.url().split("?")[0];

  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page).toHaveURL(/\/sales-receipts\/new\?copy=[a-z0-9]{20,}/);
  await expect(page.locator("input[name='line-0-description']")).toHaveValue(
    `Counter sale ${stamp}`,
  );
  await expect(page.locator("input[name='line-0-amount']")).toHaveValue("320.00");
  await expect(page.locator("input[name='date']")).toHaveValue(todayIso());

  // The receipt number does not come with it: two receipts cannot share one.
  await expect(page.getByLabel("Receipt number")).toHaveValue("");
  await page.getByLabel("Receipt number").fill(`OR2-${stamp}`);
  await page.getByRole("button", { name: "Record receipt" }).click();
  await expect(page).toHaveURL(/\/(invoices|sales-receipts)\/[a-z0-9]{20,}/);
  expect(page.url().split("?")[0]).not.toBe(original);
});
