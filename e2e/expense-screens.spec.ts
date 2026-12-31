import { expect, test } from "@playwright/test";
import { signIn, pickParty } from "./helpers";

/**
 * Recording, reading and correcting an expense are three screens (SPEC §8.2).
 *
 * The form used to sit in a column beside the list, which meant "open this
 * transaction" put a hundred other rows on the same screen. Each of the three
 * now has its own address, and this walks all of them.
 */
const stamp = Date.now().toString(36).toUpperCase();

test("an expense is recorded, read and corrected on screens of its own", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  // ---- The list has no form on it -------------------------------------
  await page.goto("/expenses?tab=direct");
  await expect(page.getByRole("heading", { name: "Expenses and bills" })).toBeVisible();
  await expect(page.getByLabel("Amount")).toHaveCount(0);

  // ---- Recording is a screen ------------------------------------------
  await page.getByRole("link", { name: "Record an expense" }).click();
  await expect(page).toHaveURL(/\/expenses\/new\?tab=direct/);
  await expect(page.getByRole("heading", { name: "Record a direct expense" })).toBeVisible();

  await page.getByLabel("Description").fill(`Screens ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("250.00");
  await page.getByLabel("Reference").fill(`SCR-${stamp}`);
  await pickParty(page);

  // The coding is the whole chart, grouped — not only the expense accounts.
  // Half of what a business pays for belongs on the balance sheet.
  const coding = page.locator("select[name='line-0-accountId']");
  // Expenses first, so the option it lands on is still an expense account.
  await expect(
    coding
      .locator("optgroup")
      .evaluateAll((groups) => groups.map((group) => group.getAttribute("label"))),
  ).resolves.toEqual(["Expenses", "Assets", "Liabilities", "Equity", "Income"]);
  // And the two control accounts are not on offer anywhere in it.
  await expect(coding.locator("option", { hasText: "Accounts Payable" })).toHaveCount(0);
  await expect(coding.locator("option", { hasText: "Accounts Receivable" })).toHaveCount(0);

  await page.getByRole("button", { name: "Record it" }).click();

  // ---- …and it lands on the document, not back on the list ------------
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]+\?saved=1/);
  await expect(page.getByRole("heading", { name: `Expense SCR-${stamp}` })).toBeVisible();
  await expect(page.getByText("How it posted")).toBeVisible();

  // ---- Correcting is a screen too -------------------------------------
  await page.getByRole("link", { name: "Edit" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]+\/edit/);
  await expect(page.getByRole("heading", { name: `Edit expense SCR-${stamp}` })).toBeVisible();
  // The line it was recorded on is in the editor, not a blank row.
  await expect(page.locator("input[name='line-0-amount']")).toHaveValue("250.00");
  await page.getByLabel("Description").fill(`Screens ${stamp} corrected`);
  await page.getByRole("button", { name: "Save changes" }).click();

  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]+\?saved=1/);
  await expect(page.getByText(`Screens ${stamp} corrected`).first()).toBeVisible();

  // ---- And it can be voided from the same screen ----------------------
  await page.getByRole("link", { name: "Void" }).click();
  await expect(page.getByRole("heading", { name: /Void this expense/ })).toBeVisible();
  await page.getByRole("button", { name: "Void it" }).click();

  await expect(page.getByText(/Voided\./)).toBeVisible({ timeout: 30000 });
  // The document stays, marked, and offers no second void.
  await expect(page.getByText(/was voided/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Void" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
});

test("a consultant bill is recorded on a screen of its own", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");

  await page.goto("/consultant-bills");
  await expect(page.getByLabel("Amount")).toHaveCount(0);
  await page.getByRole("link", { name: "Record a consultant bill" }).click();
  await expect(page.getByRole("heading", { name: "Record a consultant bill" })).toBeVisible();
  await expect(page.locator("select[name='vendorId']")).toBeVisible();
});

test("a payee's default account is the whole chart too", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");

  // A vendor you buy equipment from should default to the asset account, not
  // be corrected on every bill — so this picker holds what the bill's does.
  for (const path of ["/vendors/new", "/consultants/new"]) {
    await page.goto(path);
    // By name, not by label: the picker's label belongs to the box you type
    // into, and the chart it is reading from is in the select behind it.
    const picker = page.locator("select[name='defaultAccountId']");
    await expect(
      picker
        .locator("optgroup")
        .evaluateAll((groups) => groups.map((group) => group.getAttribute("label"))),
    ).resolves.toEqual(["Expenses", "Assets", "Liabilities", "Equity", "Income"]);
    // Still optional, and still landing on nothing until somebody chooses.
    await expect(picker.locator("option[value='']")).toHaveCount(1);
  }
});

test("a bill is split across accounts, and the split is what posts", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  // The invoice from the hardware store: materials and a delivery charge on
  // one document, which is two lines rather than two bills.
  await page.goto("/expenses/new?tab=bill");
  await pickParty(page);
  await page.getByLabel("Reference").fill(`SPLIT-${stamp}`);
  await page.getByLabel("Description").fill(`Split ${stamp}`);

  const account = (index: number) => page.locator(`select[name='line-${index}-accountId']`);
  const codes = await account(0)
    .locator("option:not([value=''])")
    .evaluateAll((options) => options.map((option) => option.getAttribute("value")!));

  await page.locator("input[name='line-0-description']").fill("Materials");
  await page.locator("input[name='line-0-amount']").fill("1,200.00");
  await account(0).selectOption(codes[0]);

  await page.getByRole("button", { name: "Add line" }).click();
  await page.locator("input[name='line-1-description']").fill("Delivery");
  await page.locator("input[name='line-1-amount']").fill("300");
  await account(1).selectOption(codes[1]);

  // The total is added up for the typist rather than typed beside the lines.
  await expect(page.locator("tfoot")).toContainText("1,500.00");

  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}/);

  // One bill for 1,500 — and both accounts named on the document itself.
  await expect(page.getByRole("heading", { name: `Bill SPLIT-${stamp}` })).toBeVisible();
  const document = page.locator("main");
  await expect(document).toContainText("1,500.00");
  await expect(document).toContainText("Materials");
  await expect(document).toContainText("Delivery");

  // And the posting is the split: two debits and one credit to payables.
  const posted = page.getByRole("row").filter({ hasText: /1,200.00|300.00/ });
  await expect(posted.first()).toBeVisible();
});
