import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The remaining lists, narrowed the same way (SPEC §8.1a, §8.5, §12).
 *
 * Purchase orders already had status and vendor and wanted dates; sales orders
 * had nothing; credit notes had nothing but their two tabs. What is worth
 * testing is that each one narrows on its own date column and that the thing
 * the list is *about* — the status on an order, the tab on a credit note —
 * survives the filtering rather than being quietly reset.
 */
test("purchase orders narrow by date, keeping status and vendor", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/purchase-orders?status=ISSUED&period=custom&from=2014-01-01&to=2014-01-31");

  await expect(page.locator("input[name='from']")).toHaveValue("2014-01-01");
  await expect(page.locator("select[name='status']")).toHaveValue("ISSUED");
  await expect(page.locator("tbody tr")).toHaveCount(0);

  // Clearing goes back to everything, and the boxes agree with the list.
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.locator("select[name='status']")).toHaveValue("ALL");
  await expect(page.locator("input[name='from']")).toHaveValue("");
});

test("sales orders narrow by date and customer", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/sales-orders");

  const picker = page.locator("select[name='customerId']");
  await expect(picker.locator("option").first()).toHaveText("All customers");
  const customerId = (await picker.locator("option").nth(1).getAttribute("value"))!;

  await page.goto(
    `/sales-orders?period=custom&from=2014-01-01&to=2014-01-31&customerId=${customerId}`,
  );
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await expect(picker).toHaveValue(customerId);

  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.locator("select[name='customerId']")).toHaveValue("");
});

test("credit notes narrow without moving you between the two tabs", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/vendor-credits?party=consultant");

  // The picker names the party the tab is about.
  await expect(page.locator("select[name='vendorId'] option").first()).toHaveText(
    "All consultants",
  );

  await page.locator("input[name='from']").fill("2014-01-01");
  await page.locator("input[name='to']").fill("2014-01-31");
  await page.getByRole("button", { name: "Apply" }).click();

  // Still the consultants' list: the filter must not drop the tab, because
  // the two tabs are two sections and not a view of one list.
  await expect(page).toHaveURL(/party=consultant/);
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await expect(page.locator("select[name='vendorId'] option").first()).toHaveText(
    "All consultants",
  );
});
