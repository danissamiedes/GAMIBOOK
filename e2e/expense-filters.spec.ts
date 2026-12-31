import { expect, test } from "@playwright/test";
import { signIn, pickParty } from "./helpers";

/**
 * Finding one expense among a year of them (SPEC §8.2, §12).
 *
 * The list is the screen somebody opens to answer a question — what did we
 * pay Meralco in November? — and the answer used to be scrolling. The dates
 * and the vendor are the two ways anybody asks it.
 *
 * What is worth a browser test here is that the filters agree with each
 * other and with the rest of the page: narrowing by vendor keeps the dates,
 * switching tabs keeps both, and the export link carries what is on screen.
 */
const stamp = Date.now().toString(36).toUpperCase();

test("the list narrows by date and by vendor, and the two work together", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  // Two expenses on the same vendor, one of them long out of this month.
  await page.goto("/expenses/new?tab=direct");
  const vendorId = await pickParty(page);
  const vendorName = (
    await page.locator("select[name='vendorId'] option:checked").innerText()
  ).trim();
  await page.getByLabel("Reference").fill(`FILT-NOW-${stamp}`);
  await page.getByLabel("Description").fill(`Filter now ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("111.00");
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);

  await page.goto("/expenses/new?tab=direct");
  // Wait for the picker's search box: a vendor chosen before the field is
  // live is undone when React takes the page over.
  await page.locator("select[name='vendorId'] + input").waitFor({ state: "attached" });
  await page.locator("select[name='vendorId']").selectOption(vendorId);
  await page.locator("input[name='date']").fill("2019-03-04");
  await page.getByLabel("Reference").fill(`FILT-OLD-${stamp}`);
  await page.getByLabel("Description").fill(`Filter old ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("222.00");
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);

  // ---- Dates -----------------------------------------------------------
  await page.goto("/expenses?tab=direct&period=all");
  await expect(page.getByRole("link", { name: `FILT-OLD-${stamp}` })).toBeVisible();

  await page.locator("select[name='period']").selectOption("month");
  await expect(page.getByRole("link", { name: `FILT-NOW-${stamp}` })).toBeVisible();
  // The old one is out of this month, and out of the list with it.
  await expect(page.getByRole("link", { name: `FILT-OLD-${stamp}` })).toHaveCount(0);

  // Typed dates win over the named period, and the boxes show what was used.
  await page.goto("/expenses?tab=direct&period=custom&from=2019-03-01&to=2019-03-31");
  await expect(page.locator("input[name='from']")).toHaveValue("2019-03-01");
  await expect(page.getByRole("link", { name: `FILT-OLD-${stamp}` })).toBeVisible();
  await expect(page.getByRole("link", { name: `FILT-NOW-${stamp}` })).toHaveCount(0);

  // ---- Vendor, on top of the dates -------------------------------------
  await page.goto("/expenses?tab=direct&period=all");
  await page.locator("select[name='vendorId'] + input").waitFor({ state: "attached" });
  await page.locator("select[name='vendorId']").selectOption(vendorId);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(new RegExp(`vendorId=${vendorId}`));
  // The URL changes before the rows do; reading them first would read the
  // page that is on its way out.
  await expect(page.getByRole("link", { name: `FILT-NOW-${stamp}` })).toBeVisible();

  const names = await page.locator("tbody tr td:nth-child(3)").allInnerTexts();
  expect(names.length).toBeGreaterThan(0);
  expect([...new Set(names.map((name) => name.trim()))]).toEqual([vendorName]);

  // The filters survive the things around the list.
  await expect(page.locator("a[href*='/expenses/export']")).toHaveAttribute(
    "href",
    new RegExp(`vendorId=${vendorId}`),
  );
  await page.getByRole("link", { name: "Bills" }).click();
  await expect(page.locator("select[name='vendorId']")).toHaveValue(vendorId);

  // ---- Nothing found, and the way back ---------------------------------
  await page.goto("/expenses?tab=direct&period=custom&from=2014-01-01&to=2014-01-31");
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.getByRole("link", { name: `FILT-NOW-${stamp}` })).toBeVisible();
});
