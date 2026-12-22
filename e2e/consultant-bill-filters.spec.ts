import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Consultant bills, narrowed (SPEC §8.2, §12).
 *
 * The list is mostly converted work orders, one per consultant per job, so by
 * the time a month is out it is long. The period and the name are how anybody
 * asks about it — and the section's own line still holds: this list is
 * consultants, and no filter widens it to a regular vendor.
 */
test("the list narrows by period and consultant", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/consultant-bills");

  const picker = page.locator("select[name='vendorId']");
  await expect(picker.locator("option").first()).toHaveText("All consultants");
  const consultantId = (await picker.locator("option").nth(1).getAttribute("value"))!;
  const consultantName = (await picker.locator("option").nth(1).innerText()).trim();

  await picker.selectOption(consultantId);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(new RegExp(`vendorId=${consultantId}`));

  const rows = page.locator("tbody tr");
  if ((await rows.count()) > 0) {
    const names = await page.locator("tbody tr td:nth-child(2)").allInnerTexts();
    expect([...new Set(names.map((name) => name.trim()))]).toEqual([consultantName]);
  }

  // A period nothing can fall in, and the way back out.
  await page.goto(
    `/consultant-bills?period=custom&from=2014-01-01&to=2014-01-31&vendorId=${consultantId}`,
  );
  await expect(page.getByText("Nothing matches those filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.locator("select[name='vendorId']")).toHaveValue("");
  await expect(page.locator("input[name='from']")).toHaveValue("");
});
