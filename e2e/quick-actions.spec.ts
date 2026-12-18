import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The Quick actions menu, and the two screens it needed before every entry in
 * it could do what it says.
 *
 * Worth a browser because the complaint it answers was a menu entry that led
 * nowhere useful: a receipt could only be imported from a spreadsheet, and a
 * customer payment could only be recorded from inside one invoice. These
 * assert the destinations exist and post, not merely that the links render.
 */

test("every quick action opens the screen that records it", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));

  await signIn(page, "owner@example.com");
  await page.goto("/dashboard");

  const menu = page.getByRole("button", { name: "Quick actions" });
  await expect(menu).toBeVisible();
  await menu.click();

  for (const label of [
    "Record bill",
    "Record direct expense",
    "Record bill payment",
    "Record invoice",
    "Record sales receipt",
    "Record customer payment",
  ]) {
    await expect(page.getByRole("link", { name: label, exact: true })).toBeVisible();
  }

  // Each one lands somewhere that can actually record the thing. The headings
  // are the proof: a link to a list with no form would pass a link check.
  const destinations: [string, RegExp][] = [
    ["Record bill", /Record a bill/i],
    ["Record direct expense", /Record a direct expense/i],
    ["Record bill payment", /Bill payments/i],
    ["Record invoice", /New invoice/i],
    ["Record sales receipt", /Record a sales receipt/i],
    ["Record customer payment", /Customer payments/i],
  ];
  for (const [label, heading] of destinations) {
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Quick actions" }).click();
    await page.getByRole("link", { name: label, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible({
      timeout: 20000,
    });
  }

  // Both payment screens carry the form itself, not a pointer to one.
  await page.goto("/bill-payments#record");
  await expect(page.getByRole("heading", { name: "Record a payment" })).toBeVisible();
  await page.goto("/payments#record");
  await expect(page.getByRole("heading", { name: "Record a payment" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("a sales receipt typed in by hand is issued and paid the same day", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/sales-receipts/new");

  const stamp = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  await page.locator('select[name="customerId"]').selectOption({ label: "Cebu Retail Group" });
  await page.locator('input[name="line-0-description"]').fill(`Counter sale ${stamp}`);
  await page.locator('input[name="line-0-amount"]').fill("1250.00");

  // A second thing on the same receipt, on an account of its own.
  await page.getByRole("button", { name: "Add line" }).click();
  await page.locator('input[name="line-1-description"]').fill(`Delivery ${stamp}`);
  await page.locator('input[name="line-1-amount"]').fill("250.00");
  const second = page.locator('select[name="line-1-accountId"]');
  const codes = await second
    .locator("option:not([value=''])")
    .evaluateAll((options) => options.map((option) => option.getAttribute("value")!));
  await second.selectOption(codes[1] ?? codes[0]);

  // The total is added up from the lines, not typed.
  await expect(page.locator("tfoot")).toContainText("1,500.00");
  await page.locator('input[name="reference"]').fill(`OR-${stamp}`);
  await page.getByRole("button", { name: "Record receipt" }).click();

  // It lands on the receipt's own page, because the receipt is an invoice.
  await expect(page.getByText(/Sales receipt recorded/i)).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(`Counter sale ${stamp}`)).toBeVisible();
  // Both lines are on the document it became.
  await expect(page.getByText(`Delivery ${stamp}`)).toBeVisible();
  await expect(page.locator("main")).toContainText("1,500.00");
  // Paid in full on the day, so nothing is left to pay and the payment form
  // that an open invoice would show is not there.
  await expect(page.getByRole("heading", { name: "Record a payment" })).toHaveCount(0);

  // And the section opens on what has been recorded, not on a blank form.
  await page.goto("/sales-receipts");
  await expect(page.getByRole("heading", { name: "Sales receipts" })).toBeVisible();
  const row = page.locator("tbody tr", { hasText: `OR-${stamp}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Cebu Retail Group");
  await expect(row).toContainText(`Counter sale ${stamp}`);
  // Two lines on this one, and the row says so rather than listing them.
  await expect(row).toContainText("and 1 more line");
  await expect(row).toContainText("1,500.00");

  // The row opens the invoice the receipt posted as — the only document.
  await row.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/invoices\/[a-z0-9]+/);
  await expect(page.getByText(`Counter sale ${stamp}`)).toBeVisible();

  // And a recorded receipt can be corrected, the way a bill can. The payment
  // on it does not stand in the way: it comes off and goes back on.
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(/\/sales-receipts\/[a-z0-9]+\/edit/);
  // Seeded with what is on the receipt, both lines of it.
  await expect(page.locator('input[name="line-0-description"]')).toHaveValue(
    `Counter sale ${stamp}`,
  );
  await expect(page.locator('input[name="line-1-description"]')).toHaveValue(`Delivery ${stamp}`);

  await page.locator('input[name="line-0-amount"]').fill("1750.00");
  await expect(page.locator("tfoot")).toContainText("2,000.00");
  await page.getByRole("button", { name: "Save the correction" }).click();

  await expect(page.getByText(/Corrected/i)).toBeVisible({ timeout: 20000 });
  // Still one document, still numbered, still paid in full for the new total.
  await expect(page.locator("main")).toContainText("2,000.00");
  await expect(page.getByRole("heading", { name: "Record a payment" })).toHaveCount(0);
});

test("a customer payment is recorded from the payments screen", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/payments#record");

  await page.locator('select[name="customer"]').selectOption({ label: "Cebu Retail Group" });
  await page.getByRole("button", { name: "Show what is open" }).click();
  await expect(page.getByRole("heading", { name: "Record a payment" })).toBeVisible({
    timeout: 20000,
  });

  const stamp = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  const reference = `E2E-${stamp}`;
  const lines = page.locator('input[name^="apply-"]');
  const count = await lines.count();

  if (count > 0) {
    // Against the oldest open invoice: part of it, so the invoice stays open
    // and the next run has something to pay too.
    for (let index = 0; index < count; index++) await lines.nth(index).fill("");
    await lines.first().fill("100.00");
  }
  await page.locator('input[name="amount"]').fill("100.00");
  await page.locator('input[name="reference"]').fill(reference);
  await page.getByRole("button", { name: "Record payment" }).click();

  await expect(page.getByText(/Payment recorded/i)).toBeVisible({ timeout: 20000 });
  const row = page.locator("tbody tr").filter({ hasText: "Cebu Retail Group" }).first();
  await expect(row).toContainText("100.00");
});
