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
test("the header box ticks and unticks the whole list", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/work-orders/send?status=ALL&emailed=never");

  const rows = page.locator("input[type=checkbox][name='workOrderId']");
  const count = await rows.count();
  test.skip(count < 2, "needs at least two sendable work orders");

  const all = page.getByRole("checkbox", { name: "Select every work order listed" });
  await expect(all).not.toBeChecked();

  await all.check();
  for (let index = 0; index < count; index++) await expect(rows.nth(index)).toBeChecked();

  // Unticking one row makes the header box neither on nor off.
  await rows.first().uncheck();
  await expect(all).toHaveJSProperty("indeterminate", true);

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
