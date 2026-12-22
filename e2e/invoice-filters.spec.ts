import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The invoices list, narrowed (SPEC §8.1, §12).
 *
 * It had status buttons and nothing else, so "what did we invoice this
 * customer last quarter" meant reading the page. The dates and the name join
 * the status rather than replacing it, and the three have to survive each
 * other: picking a status must not drop the dates, and applying dates must
 * not drop the status.
 */
const stamp = Date.now().toString(36).toUpperCase();

test("status, dates and customer narrow together", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  await page.goto("/invoices");
  const picker = page.locator("select[name='customerId']");
  await expect(picker.locator("option").first()).toHaveText("All customers");
  const customerId = (await picker.locator("option").nth(1).getAttribute("value"))!;
  const customerName = (await picker.locator("option").nth(1).innerText()).trim();

  // An invoice for that customer, dated years back so the dates can exclude it.
  await page.goto("/invoices/new");
  await page.locator("select[name='customerId']").selectOption(customerId);
  await page.locator("input[name='issueDate'], input[name='date']").first().fill("2019-03-04");
  await page.locator("input[name='line-0-description']").first().fill(`INVF-OLD-${stamp}`);
  await page.locator("input[name='line-0-quantity']").first().fill("1");
  await page.locator("input[name='line-0-rate']").first().fill("500.00");
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\/[a-z0-9]{20,}/);

  // ---- The customer ----------------------------------------------------
  await page.goto("/invoices?period=all");
  await picker.selectOption(customerId);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(new RegExp(`customerId=${customerId}`));
  await expect(page.locator("tbody tr").first()).toBeVisible();

  const names = await page.locator("tbody tr td:nth-child(2)").allInnerTexts();
  expect(names.length).toBeGreaterThan(0);
  expect([...new Set(names.map((name) => name.trim()))]).toEqual([customerName]);

  // ---- A status button keeps the customer ------------------------------
  await page.getByRole("link", { name: "issued", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`customerId=${customerId}`));
  await expect(page.locator("select[name='customerId']")).toHaveValue(customerId);

  // ---- The dates, on top of both ---------------------------------------
  await page.goto(
    `/invoices?status=ALL&period=custom&from=2019-03-01&to=2019-03-31&customerId=${customerId}`,
  );
  await expect(page.getByText("2019", { exact: false }).first()).toBeVisible();
  const issued = await page.locator("tbody tr td:nth-child(3)").allInnerTexts();
  expect(issued.every((date) => date.includes("2019"))).toBe(true);

  // ---- Nothing found, and the way back ---------------------------------
  await page.goto(
    `/invoices?status=ALL&period=custom&from=2014-01-01&to=2014-01-31&customerId=${customerId}`,
  );
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.locator("select[name='customerId']")).toHaveValue("");
});
