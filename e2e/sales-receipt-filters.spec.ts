import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Finding one sale among a year of them (SPEC §8.3, §12).
 *
 * A studio takes a few receipts a day, so by the time somebody asks what a
 * particular customer paid, scrolling is not an answer. The dates were already
 * here; the name is the other half of how that question is asked.
 */
const stamp = Date.now().toString(36).toUpperCase();

test("the list narrows to one customer, and the dates still apply", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  await page.goto("/sales-receipts");
  const picker = page.locator("select[name='customerId']");
  await expect(picker.locator("option").first()).toHaveText("All customers");

  // Two receipts for one customer, one of them long out of this month.
  const customerId = await picker.locator("option").nth(1).getAttribute("value");
  const customerName = (await picker.locator("option").nth(1).innerText()).trim();

  for (const [date, label] of [
    ["", `SRF-NOW-${stamp}`],
    ["2019-03-04", `SRF-OLD-${stamp}`],
  ] as const) {
    await page.goto("/sales-receipts/new");
    await page.locator("select[name='customerId']").selectOption(customerId!);
    if (date) await page.locator("input[name='date']").fill(date);
    await page.locator("input[name='line-0-description']").first().fill(label);
    await page.locator("input[name='line-0-amount']").first().fill("150.00");
    await page.getByRole("button", { name: "Record receipt" }).click();
    await page.waitForTimeout(2500);
  }

  // ---- One customer ----------------------------------------------------
  await page.goto("/sales-receipts?period=all");
  await picker.selectOption(customerId!);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(new RegExp(`customerId=${customerId}`));
  await expect(page.getByText(`SRF-NOW-${stamp}`).first()).toBeVisible();

  const names = await page.locator("tbody tr td:nth-child(4)").allInnerTexts();
  expect(names.length).toBeGreaterThan(0);
  expect([...new Set(names.map((name) => name.trim()))]).toEqual([customerName]);

  // ---- And the dates on top of it --------------------------------------
  await page.goto(
    `/sales-receipts?period=custom&from=2019-03-01&to=2019-03-31&customerId=${customerId}`,
  );
  await expect(page.getByText(`SRF-OLD-${stamp}`).first()).toBeVisible();
  await expect(page.getByText(`SRF-NOW-${stamp}`)).toHaveCount(0);

  // ---- Nothing found, and the way back ---------------------------------
  await page.goto(
    `/sales-receipts?period=custom&from=2014-01-01&to=2014-01-31&customerId=${customerId}`,
  );
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.locator("select[name='customerId']")).toHaveValue("");
});
