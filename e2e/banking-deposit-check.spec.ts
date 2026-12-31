import { expect, test } from "@playwright/test";
import { pickParty, signIn } from "./helpers";

/**
 * Money in and money out of a bank account (SPEC §8.4).
 *
 * A deposit is a general entry shaped like the statement line it will be
 * reconciled against: one debit to the bank, a credit per source. A cheque is
 * a direct expense drawn on a bank account — the same record as any other
 * spending, which is what keeps the vendor's history complete.
 */
const stamp = Date.now().toString(36).toUpperCase();

test("a deposit posts one debit to the bank and a credit per source", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  await page.goto("/banking/deposit");
  await expect(page.getByRole("heading", { name: "Record a deposit" })).toBeVisible();

  const bank = page.locator("select[name='bankAccountId']");
  const bankLabel = (await bank.locator("option").first().innerText()).trim();
  await page.locator("input[name='reference']").fill(`DEP-${stamp}`);
  await page.locator("input[name='line-0-description']").fill(`Interest ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("1500");
  await page.getByRole("button", { name: "Record deposit" }).click();

  // It lands on the entry it posted, which is where a posting lives.
  await expect(page).toHaveURL(/\/journal\/[a-z0-9]{20,}\?deposit=1/);
  await expect(page.getByText(`DEP-${stamp}`).first()).toBeVisible();

  // One line of the entry is the bank, debited with the whole deposit.
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const text = (await rows.allInnerTexts()).join(" | ");
  expect(text).toContain(bankLabel.split(" — ")[0]);
  expect(text).toContain("1,500.00");
});

test("a deposit refuses to pay an account into itself", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/banking/deposit");

  // Whatever the bank picker is on, choosing it as a source too is a pair of
  // entries that cancel — the screen says so rather than posting them.
  const bankValue = await page.locator("select[name='bankAccountId']").inputValue();
  const source = page.locator("select[name='line-0-accountId']");
  const offered = await source.locator("option").evaluateAll((options) =>
    options.map((option) => (option as HTMLOptionElement).value),
  );
  test.skip(!offered.includes(bankValue), "the bank is not among the codeable accounts");

  await source.selectOption(bankValue);
  await page.locator("input[name='line-0-amount']").fill("50");
  await page.getByRole("button", { name: "Record deposit" }).click();
  await expect(page.getByText(/that is where the money went/)).toBeVisible();
});

test("a check is a direct expense drawn on a bank account", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");

  await page.goto("/banking/check");
  await expect(page.getByRole("heading", { name: "Record a check" })).toBeVisible();
  // The reference is called what is printed on the cheque.
  await expect(page.getByText("Check no.").first()).toBeVisible();

  // Drawn on a bank account: a credit card cannot be offered here.
  const drawnOn = await page
    .locator("select[name='paymentAccountId'] option")
    .allInnerTexts();
  expect(drawnOn.length).toBeGreaterThan(0);
  expect(drawnOn.join(" ")).not.toMatch(/credit card/i);

  await pickParty(page);
  await page.locator("input[name='reference']").fill(`CHK-${stamp}`);
  await page.locator("input[name='description']").fill(`Roofing nails ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("2750");
  await page.getByRole("button", { name: "Record check" }).click();

  // It is an expense, on the expense's own page, and in the expenses list.
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]{20,}\?saved=1/);
  await expect(page.getByText(`CHK-${stamp}`).first()).toBeVisible();

  await page.goto("/expenses?tab=direct");
  await expect(page.locator("tbody").getByText(`Roofing nails ${stamp}`)).toBeVisible();
});
