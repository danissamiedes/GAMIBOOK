import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Parent and sub-accounts (SPEC §4.1).
 *
 * The two things worth driving a browser for: that the add form really does
 * let the parent overrule the type selects, and that the P&L prints the
 * parent's own line, the child indented under it, and a roll-up — without
 * moving the section total, which is the whole promise.
 */
test("a sub-account is filed under its parent and subtotalled with it", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await signIn(page, "owner@example.com");
  await page.goto("/accounts");

  // Codes of our own, so the test never depends on seed data it mutates —
  // and random, so a re-run against the same database does not land on the
  // accounts the last run made and post to them twice.
  const stamp = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  const parentCode = `81${stamp}`;
  const childCode = `91${stamp}`;

  await page.locator('input[name="code"]').fill(parentCode);
  await page.locator('input[name="name"]').fill("Payroll E2E");
  await page.locator('select[name="type"]').selectOption("EXPENSE");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("link", { name: parentCode, exact: true })).toBeVisible({
    timeout: 15000,
  });

  // The child names a parent, and leaves the type selects saying ASSET — the
  // parent is meant to overrule them.
  await page.locator('input[name="code"]').fill(childCode);
  await page.locator('input[name="name"]').fill("Teachers E2E");
  await page.locator('select[name="type"]').selectOption("ASSET");
  await page.locator('select[name="parentId"]').selectOption({ label: `${parentCode} — Payroll E2E` });
  await page.getByRole("button", { name: "Add account" }).click();

  const childLink = page.getByRole("link", { name: childCode, exact: true });
  await expect(childLink).toBeVisible({ timeout: 15000 });

  // Filed as an expense, under its parent, not as the asset the form said.
  const parentRow = page.locator("tr", { hasText: "Payroll E2E" }).first();
  await expect(parentRow.getByText("has sub-accounts")).toBeVisible();
  await page.screenshot({
    path: "/tmp/claude-0/-home-user-GAMIBOOK/be7517e0-545d-576f-9716-dd3de778d1b9/scratchpad/sub-accounts-chart.png",
    fullPage: true,
  });

  // The parent cannot itself become a sub-account while it has one.
  await page.getByRole("link", { name: parentCode, exact: true }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  await expect(page.locator('select[name="parentId"]')).toBeDisabled();
  await expect(page.getByText(/sub-accounts go only one level deep/i)).toBeVisible();

  // And the child's own screen shows which parent it is under.
  await page.goto("/accounts");
  await childLink.click();
  await expect(page.locator('select[name="parentId"]')).toBeEnabled();
  await expect(page.locator('select[name="parentId"]')).not.toHaveValue("");

  expect(errors).toEqual([]);
});

test("the P&L prints the parent, the sub-account and a roll-up", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await signIn(page, "owner@example.com");

  const stamp = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  const parentCode = `82${stamp}`;
  const childCode = `92${stamp}`;

  await page.goto("/accounts");
  await page.locator('input[name="code"]').fill(parentCode);
  await page.locator('input[name="name"]').fill("Payroll Report");
  await page.locator('select[name="type"]').selectOption("EXPENSE");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("link", { name: parentCode, exact: true })).toBeVisible({
    timeout: 15000,
  });

  await page.locator('input[name="code"]').fill(childCode);
  await page.locator('input[name="name"]').fill("Teachers Report");
  await page
    .locator('select[name="parentId"]')
    .selectOption({ label: `${parentCode} — Payroll Report` });
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("link", { name: childCode, exact: true })).toBeVisible({
    timeout: 15000,
  });

  // 100 straight to the parent, 250 to the sub-account — the case the roll-up
  // exists for, where neither line on its own is the answer.
  await page.goto("/journal/new");
  await page.locator('[name="memo"]').fill(`Sub-account roll-up ${parentCode}`);
  await page
    .locator('[name="line-0-accountId"]')
    .selectOption({ label: `${parentCode} — Payroll Report` });
  await page.locator('[name="line-0-debit"]').fill("100.00");
  await page
    .locator('[name="line-1-accountId"]')
    .selectOption({ label: `${childCode} — Payroll Report:Teachers Report` });
  await page.locator('[name="line-1-debit"]').fill("250.00");
  await page.getByRole("button", { name: "Add line" }).click();
  await page.locator('[name="line-2-accountId"]').selectOption({ label: "1010 — Cash on Hand" });
  await page.locator('[name="line-2-credit"]').fill("350.00");
  await page.getByRole("button", { name: "Post entry" }).click();
  await expect(page).toHaveURL(/\/journal\/[a-z0-9]{20,}$/, { timeout: 20000 });

  await page.goto("/reports/profit-loss");
  await expect(page.getByRole("heading", { name: "Profit & Loss" })).toBeVisible();

  // Three lines: the parent's own 100, the child's 250 indented under it, and
  // the roll-up that says 350 so nobody has to add them up.
  const parentRow = page.locator("tr", { hasText: `${parentCode} Payroll Report` }).first();
  await expect(parentRow).toContainText("100.00");
  const childRow = page.locator("tr", { hasText: `${childCode} Teachers Report` }).first();
  await expect(childRow).toContainText("250.00");
  // Indented one step further than its parent.
  await expect(childRow.locator("td").first()).toHaveClass(/pl-12/);
  await expect(parentRow.locator("td").first()).toHaveClass(/pl-6/);

  const rollUp = page.locator("tr", { hasText: `Total ${parentCode} Payroll Report` }).first();
  await expect(rollUp).toContainText("350.00");

  // And the statement reads in the right order: gross profit closes the cost
  // of sales, not the expenses. Both views, since they are built separately.
  for (const path of ["/reports/profit-loss", "/reports/profit-loss-monthly"]) {
    await page.goto(path);
    const labels = await page
      .locator("tbody tr")
      .evaluateAll((trs) => trs.map((tr) => tr.children[0]?.textContent?.trim() ?? ""));
    const at = (label: string) => labels.findIndex((text) => text === label);
    expect(at("Total cost of sales")).toBeGreaterThan(-1);
    expect(at("Gross profit")).toBe(at("Total cost of sales") + 1);
    expect(at("Gross profit")).toBeLessThan(at("Total expenses"));
    expect(at("Operating income")).toBe(at("Total expenses") + 1);
    expect(at("Net income")).toBe(labels.length - 1);
  }

  await page.screenshot({
    path: "/tmp/claude-0/-home-user-GAMIBOOK/be7517e0-545d-576f-9716-dd3de778d1b9/scratchpad/sub-accounts-pl.png",
    fullPage: true,
  });

  expect(errors).toEqual([]);
});
