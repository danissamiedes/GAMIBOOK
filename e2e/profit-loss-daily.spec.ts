import { expect, test } from "@playwright/test";
import { pickParty, signIn } from "./helpers";

/**
 * Profit & Loss by day (SPEC §12.1).
 *
 * What is worth checking through a browser is the two things the page itself
 * decides: which days it opens on, and that it refuses a range it cannot draw
 * instead of printing a table that stops partway. The arithmetic is covered
 * against the plain P&L in the unit tests.
 */
test("opens on the last seven days, one column each", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/profit-loss-daily");

  await expect(page.getByRole("heading", { name: "Profit & Loss by day" })).toBeVisible();

  const headers = await page.locator("thead th").allInnerTexts();
  // Account, seven days, Total.
  expect(headers).toHaveLength(9);
  expect(headers[0]).toBe("ACCOUNT");
  expect(headers.at(-1)).toBe("TOTAL");
  // Each day column names its weekday — the point of a daily column.
  for (const label of headers.slice(1, -1)) {
    expect(label).toMatch(/^(MON|TUE|WED|THU|FRI|SAT|SUN), [A-Z]{3} \d{1,2}/);
  }
});

test("draws every day in the range, posted to or not", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  // One expense inside the week, because a period with nothing in it is an
  // empty state and not a grid of blank columns. What is being tested is the
  // six days around it: posted to or not, each one gets its column.
  const stamp = Date.now().toString(36).toUpperCase();
  await page.goto("/expenses/new?tab=direct");
  await page.locator("input[name='date']").fill("2026-12-16");
  await pickParty(page);
  await page.locator("input[name='reference']").fill(`PLD-${stamp}`);
  await page.locator("input[name='description']").fill(`Daily column ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("1200");
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);

  await page.goto("/reports/profit-loss-daily?period=custom&from=2026-12-14&to=2026-12-20");

  // allInnerTexts() does not wait: read the row only once it is drawn, or an
  // empty array comes back and the failure blames the report.
  await expect(page.locator("thead th").first()).toBeVisible();
  const headers = await page.locator("thead th").allInnerTexts();
  expect(headers.slice(1, -1)).toEqual([
    "MON, DEC 14",
    "TUE, DEC 15",
    "WED, DEC 16",
    "THU, DEC 17",
    "FRI, DEC 18",
    "SAT, DEC 19",
    "SUN, DEC 20",
  ]);
});

test("says so rather than drawing a range it cannot fit", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/profit-loss-daily?period=custom&from=2024-01-01&to=2026-12-22");

  await expect(page.getByText(/day-by-day P&L is drawn up to 400 columns/)).toBeVisible();
  await expect(page.locator("thead th")).toHaveCount(0);
});

test("is in the Reporting menu, next to the monthly one", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/profit-loss");

  await page.getByRole("button", { name: "Reporting" }).first().click();
  const link = page.getByRole("link", { name: "P&L by day" });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/reports\/profit-loss-daily/);
});
