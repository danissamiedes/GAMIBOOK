import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Clicking a figure on a statement (SPEC §12).
 *
 * The point of the link is not that it is a link: it is that the lines it
 * lands on are the lines that figure is made of, over the period that figure
 * was struck for. A month column that drilled into the whole year, or a total
 * that drilled into one of its accounts, would be worse than no link at all —
 * so what these check is the destination's own total and its period.
 */
function toNumber(text: string): number {
  return Number(text.replace(/[^0-9.-]/g, ""));
}

/** The figure in a report row, and where it leads. */
async function figure(page: Page, rowName: RegExp) {
  const row = page.getByRole("row", { name: rowName }).first();
  const link = row.getByRole("link").filter({ hasText: /[0-9]/ }).first();
  return {
    row,
    link,
    amount: toNumber((await link.textContent()) ?? ""),
    href: (await link.getAttribute("href")) ?? "",
  };
}

test("a total on the profit and loss leads to the lines behind it", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/profit-loss?from=2026-01-01&to=2026-12-31");

  await expect(page.getByRole("heading", { name: "Profit & Loss" })).toBeVisible();
  const expenses = await figure(page, /^Total expenses/);
  test.skip(expenses.amount === 0, "This book has no expenses in the period");

  await expenses.link.click();

  // Several expense accounts land on transaction detail; a book with exactly
  // one lands on that account's own screen. Either way the period travelled.
  await expect(page).toHaveURL(/to=2026-12-31/);
  await expect(page).toHaveURL(/from=2026-01-01/);

  if (page.url().includes("/reports/transactions")) {
    await expect(page.getByRole("heading", { name: "Total expenses" })).toBeVisible();
    await expect(page.getByText("01/01/2026 to 12/31/2026")).toBeVisible();
    const total = page.getByRole("row", { name: /^Total — / }).first();
    expect(toNumber((await total.textContent()) ?? "")).toBeCloseTo(expenses.amount, 2);
  }
});

test("a month column leads to that month, not to the whole year", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/profit-loss-monthly?from=2026-01-01&to=2026-12-31");

  await expect(page.getByRole("heading", { name: /Profit & Loss by month/ })).toBeVisible();

  // Any linked month figure anywhere on the statement: a month with nothing in
  // it is deliberately not a link, so the hrefs on screen are the months that
  // have postings.
  const links = page.locator("tbody a[href*='to=2026-']");
  const count = await links.count();
  test.skip(count === 0, "This book has nothing posted in 2026");

  const hrefs = await links.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("href") ?? ""),
  );
  // Each one spans a single month: the from and the to share a month number,
  // and the to is that month's last day.
  const monthly = hrefs.filter((href) => {
    const from = /from=2026-(\d\d)-01/.exec(href);
    const to = /to=2026-(\d\d)-(\d\d)/.exec(href);
    return Boolean(from && to && from[1] === to[1]);
  });
  expect(monthly.length).toBeGreaterThan(0);

  const [href] = monthly;
  const month = /from=2026-(\d\d)-01/.exec(href)![1];
  await page.goto(href);
  await expect(page.getByText(new RegExp(`${month}/01/2026 to ${month}/\\d\\d/2026`))).toBeVisible();
});

test("a balance sheet figure leads to everything up to the as-of date", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/balance-sheet?to=2026-12-31");

  await expect(page.getByRole("heading", { name: "Balance Sheet" })).toBeVisible();
  const assets = await figure(page, /^Total assets/);
  test.skip(assets.amount === 0, "This book has no assets as at that date");

  // No `from`: a balance is everything posted up to the date, so the drill has
  // to be open at the start or it would state a different number.
  expect(assets.href).toContain("to=2026-12-31");
  expect(assets.href).not.toContain("from=");

  await assets.link.click();
  if (page.url().includes("/reports/transactions")) {
    await expect(page.getByText("up to 12/31/2026")).toBeVisible();
    const total = page.getByRole("row", { name: /^Total — / }).first();
    expect(toNumber((await total.textContent()) ?? "")).toBeCloseTo(assets.amount, 2);
  }
});

test("the trial balance's own figures lead to their lines", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");
  await page.goto("/reports/trial-balance?from=2026-01-01&asOf=2026-12-31");

  await expect(page.getByRole("heading", { name: "Trial Balance" })).toBeVisible();
  const rows = page.locator("tbody a[href*='/reports/']");
  test.skip((await rows.count()) === 0, "This book has nothing posted in the period");

  // Both the account name and its figure lead to the same place, over the
  // period in the controls above rather than the whole of the books.
  const amount = page.locator("tbody td a[href*='to=2026-12-31']").last();
  const href = (await amount.getAttribute("href")) ?? "";
  expect(href).toContain("from=2026-01-01");

  // And the report total leads to every line behind it, totalled on both
  // sides because a trial balance spans both.
  const total = page.getByRole("row", { name: /^Total/ }).last();
  const grand = total.getByRole("link").first();
  if ((await grand.count()) > 0) {
    await grand.click();
    await expect(page).toHaveURL(/\/reports\/(transactions|account)/);
    await expect(page.getByText("01/01/2026 to 12/31/2026")).toBeVisible();
  }
});
