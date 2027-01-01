import { expect, test } from "@playwright/test";
import { pickParty, signIn } from "./helpers";

/**
 * The last step of a drill-down (SPEC §12): from a figure on a report, to the
 * lines behind it, to the document itself. The reference column is what makes
 * that step possible — and clicking it has to land on the very document the
 * line came from, not on a list of them.
 */
const stamp = Date.now().toString(36).toUpperCase();

/** The year the books are in, so the statement covers what was just posted. */
function thisYear(): { from: string; to: string } {
  const year = new Date().getUTCFullYear();
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

test("a drilled line's reference opens the expense it came from", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  // A direct expense carrying the supplier's own number.
  await page.goto("/expenses/new");
  await page.locator("select[name='vendorId'] + input").waitFor({ state: "attached" });
  await pickParty(page);
  await page.getByLabel("Description").fill(`Drill source ${stamp}`);
  await page.getByLabel("Reference").fill(`SI-${stamp}`);
  await page.locator("input[name='line-0-description']").fill("Supplies");
  await page.locator("input[name='line-0-amount']").fill("640.00");
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);
  const expense = page.url().split("?")[0];

  // The lines behind the account it was coded to — the page a figure on the
  // statement opens, reached here by the account itself so the test does not
  // depend on which section of the statement that account sits in.
  await page.goto(`${expense}/edit`);
  const account = await page.locator("select[name='line-0-accountId']").inputValue();
  expect(account).toBeTruthy();
  const { from, to } = thisYear();
  await page.goto(`/reports/transactions?accounts=${account}&from=${from}&to=${to}`);
  await expect(page.getByRole("columnheader", { name: "Reference" }).first()).toBeVisible();

  // And the reference is a link to that very document.
  const reference = page.getByRole("link", { name: `SI-${stamp}` }).first();
  await expect(reference).toBeVisible();
  await reference.click();
  await expect(page).toHaveURL(expense);
  await expect(page.getByRole("heading", { name: new RegExp(`SI-${stamp}`) })).toBeVisible();
});

test("every reference printed on a drill-down opens something that exists", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@example.com");

  // A year the books have plenty in, drilled from the statement itself.
  await page.goto("/reports/profit-loss?from=2026-01-01&to=2026-12-31");
  await page
    .getByRole("row", { name: /^Total expenses/ })
    .first()
    .getByRole("link")
    .filter({ hasText: /[0-9]/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/reports\/(transactions|account)/);
  await expect(page.getByRole("columnheader", { name: "Reference" }).first()).toBeVisible();

  const links = page.locator(
    "tbody a[href^='/expenses/'], tbody a[href^='/invoices/'], tbody a[href^='/bill-payments/']",
  );
  const count = await links.count();
  expect(count).toBeGreaterThan(0);
  for (const href of await links.evaluateAll((nodes) =>
    nodes.slice(0, 5).map((node) => (node as HTMLAnchorElement).getAttribute("href") ?? ""),
  )) {
    const response = await page.request.get(href);
    expect(response.status(), href).toBe(200);
  }
});
