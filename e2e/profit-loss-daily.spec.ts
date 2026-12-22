import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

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
  await page.goto("/reports/profit-loss-daily?period=custom&from=2026-12-14&to=2026-12-20");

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
