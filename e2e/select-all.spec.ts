import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * One box for the whole column (SPEC §3).
 *
 * "Send them all" is the usual answer on a send screen, and it used to be one
 * click per row. What is worth testing is the honest part: the header box
 * follows the rows when one of them is unticked, rather than claiming "all"
 * over a list that is not all.
 */
test("the work orders list ticks and unticks what can be acted on", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  // A draft of our own, so there is always something tickable: a work order
  // already approved and billed has no box, and on a worked-in book that can
  // be all of them.
  const stamp = Date.now().toString(36).toUpperCase();
  await page.goto("/work-orders/new");
  await page.locator("input[name='line-0-description']").fill(`Select all ${stamp}`);
  await page.locator("input[name='line-0-quantity']").fill("1");
  await page.locator("input[name='line-0-rate']").fill("400");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(page).toHaveURL(/\/work-orders\/[a-z0-9]{20,}/);

  await page.goto("/work-orders?status=ALL");
  const rows = page.locator("input[type=checkbox][name='selected']");
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();

  const all = page.getByRole("checkbox", { name: "Select every work order listed" });
  await all.check();
  for (let index = 0; index < count; index++) await expect(rows.nth(index)).toBeChecked();

  // A work order already approved and billed has no box, so the count of
  // ticked boxes can never exceed the count of boxes there are.
  expect(await page.locator("input[type=checkbox][name='selected']:checked").count()).toBe(count);

  await all.uncheck();
  for (let index = 0; index < count; index++) await expect(rows.nth(index)).not.toBeChecked();
});

test("the header box ticks and unticks the whole list", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/work-orders/send?status=ALL");

  const rows = page.locator("input[type=checkbox][name='workOrderId']");
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();

  const all = page.getByRole("checkbox", { name: "Select every work order listed" });
  await expect(all).not.toBeChecked();

  await all.check();
  for (let index = 0; index < count; index++) await expect(rows.nth(index)).toBeChecked();

  // Unticking one row makes the header box neither on nor off — unless that
  // row was the only one, when "none ticked" is the whole truth.
  await rows.first().uncheck();
  await expect(all).toHaveJSProperty("indeterminate", count > 1);

  // From half-ticked, a click means "all" — the browser's own rule for a box
  // in that state, and the one people expect from every other list like this.
  await all.click();
  await expect(all).toBeChecked();
  for (let index = 0; index < count; index++) await expect(rows.nth(index)).toBeChecked();

  // And the click after that clears the lot.
  await all.click();
  for (let index = 0; index < count; index++) await expect(rows.nth(index)).not.toBeChecked();
  await expect(all).toHaveJSProperty("indeterminate", false);
});
