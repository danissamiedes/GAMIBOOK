import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Adding a vendor without leaving the expense (SPEC §8.2).
 *
 * The property worth a browser test is the one the feature exists for: the
 * half-typed expense is still there afterwards. A pop-out that saved the
 * vendor but lost the reference and the coding would be worse than the trip
 * to the Vendors screen it replaces.
 */
const stamp = Date.now().toString(36).toUpperCase();
const vendor = `Davao Light- hiway ${stamp}`;

test("a new vendor is added from the expense form, and nothing typed is lost", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  // Type the expense first: this is the state that must survive.
  await page.getByLabel("Description").fill(`Quick add ${stamp}`);
  await page.getByLabel("Reference").fill(`QA-${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("1780.50");

  const select = page.locator("select[name='vendorId']");
  await expect(select.locator("option", { hasText: vendor })).toHaveCount(0);

  await page.getByRole("button", { name: "+ New" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "New vendor" })).toBeVisible();

  await dialog.locator("input").first().fill(vendor);
  await dialog.getByRole("button", { name: "Add vendor" }).click();

  // Added, chosen, and said so.
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`${vendor} added and selected.`)).toBeVisible();
  await expect(select.locator("option:checked")).toHaveText(vendor);

  // Still on the form, with everything that was typed.
  await expect(page).toHaveURL(/\/expenses\/new/);
  await expect(page.getByLabel("Reference")).toHaveValue(`QA-${stamp}`);
  await expect(page.getByLabel("Description")).toHaveValue(`Quick add ${stamp}`);
  await expect(page.locator("input[name='line-0-amount']")).toHaveValue("1780.50");

  // And the expense records against the vendor that was just added.
  await page.getByRole("button", { name: "Record it" }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]+\?saved=1/);
  await expect(page.getByRole("heading", { name: `Expense QA-${stamp}` })).toBeVisible();
  await expect(page.getByText(vendor).first()).toBeVisible();
});

test("typing a name already on the list picks that one rather than making a second", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  await page.getByRole("button", { name: "+ New" }).click();
  const dialog = page.locator("dialog[open]");
  // Same name, different case: two vendors spelled the same are a
  // reconciliation problem later, and nobody means to make one.
  await dialog.locator("input").first().fill(vendor.toLowerCase());
  await dialog.getByRole("button", { name: "Add vendor" }).click();

  await expect(page.getByText(/was already on the list, so that one is selected/)).toBeVisible();
  const select = page.locator("select[name='vendorId']");
  await expect(select.locator("option", { hasText: vendor })).toHaveCount(1);
});

test("an empty name is refused, with the pop-out left open", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  await page.getByRole("button", { name: "+ New" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("button", { name: "Add vendor" }).click();

  await expect(dialog.getByRole("alert")).toHaveText("Give the vendor a name.");
  await expect(dialog).toHaveCount(1);
});
