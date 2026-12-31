import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Adding a party without leaving the document (SPEC §8.2).
 *
 * The property worth a browser test is the one the feature exists for: the
 * half-typed document is still there afterwards. A pop-out that saved the
 * vendor but lost the reference and the coding would be worse than the trip
 * to the Vendors screen it replaces.
 *
 * The second is that "+ New …" is a row in the picker rather than a value:
 * choosing it must never end up submitted as a vendor id.
 */
const stamp = Date.now().toString(36).toUpperCase();
const vendor = `Davao Light- hiway ${stamp}`;
const customer = `Panabo Studio ${stamp}`;

/**
 * The picker is a box you type into with the list under it, and the select
 * that carries the value sits hidden beside them — so the box is the select's
 * next sibling and the list is the one after that. Every helper here goes
 * through the field's own name: `getByRole("combobox")` would also catch the
 * company switcher in the header, which is a dropdown too.
 */
const pickerBox = (page: Page, field: string) => page.locator(`select[name='${field}'] + input`);
// The list is drawn against the window so a table cannot clip it, which puts
// it at the end of the page rather than beside its field. Only one is ever
// open, so there is nothing to tell apart.
const pickerList = (page: Page) => page.locator("ul[role='listbox']");

/** The field is live — and its value will stick — once its box is there. */
const pickerReady = (page: Page, field: string) =>
  pickerBox(page, field).waitFor({ state: "attached" });

/** Opening the quick-add pop-out from its row in the list. */
async function openQuickAdd(page: Page, field: string, what: string) {
  await pickerBox(page, field).click();
  await pickerList(page).getByRole("option", { name: `+ New ${what}…` }).click();
}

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

  // The row is in the list, above the names, and it is not a vendor: the
  // field it leaves behind is still empty.
  await pickerBox(page, "vendorId").click();
  await expect(pickerList(page).getByRole("option").nth(1)).toHaveText("+ New vendor…");
  await pickerList(page).getByRole("option", { name: "+ New vendor…" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "New vendor" })).toBeVisible();
  // Opening it chose nothing: the field is still empty behind the pop-out.
  await expect(select).toHaveValue("");

  await dialog.locator("input").first().fill(vendor);
  await dialog.getByRole("button", { name: "Add vendor" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`${vendor} added and selected.`)).toBeVisible();
  await expect(select.locator("option:checked")).toHaveText(vendor);
  // And the box somebody reads shows the name, not an id.
  await expect(pickerBox(page, "vendorId")).toHaveValue(vendor);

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

test("cancelling leaves the field on what it already held", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  const select = page.locator("select[name='vendorId']");
  await pickerReady(page, "vendorId");
  await select.selectOption({ label: vendor });
  await openQuickAdd(page, "vendorId", "vendor");
  await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();

  await expect(select.locator("option:checked")).toHaveText(vendor);
});

test("a vendor is required: the form will not record without one", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  // Everything else filled, so the vendor is the only thing the browser can
  // stop on and the field it lands on is the one being tested.
  await page.getByLabel("Description").fill(`Required ${stamp}`);
  await page.getByLabel("Reference").fill(`REQ-${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("10.00");
  await page.getByRole("button", { name: "Record it" }).click();

  // Nothing navigated: the browser stopped at the empty picker.
  await expect(page).toHaveURL(/\/expenses\/new/);
  // The visible box carries `required`, so the browser's own message lands
  // where the eye already is rather than on a field nobody can see.
  await expect(pickerBox(page, "vendorId")).toBeFocused();
});

test("typing a name already on the list picks that one rather than making a second", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  await openQuickAdd(page, "vendorId", "vendor");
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

  await openQuickAdd(page, "vendorId", "vendor");
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("button", { name: "Add vendor" }).click();

  await expect(dialog.getByRole("alert")).toHaveText("Give the vendor a name.");
  await expect(dialog).toHaveCount(1);
});

test("a customer is added from the invoice form, and the lines survive", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/invoices/new");

  const select = page.locator("select[name='customerId']");
  await expect(select.locator("option", { hasText: customer })).toHaveCount(0);

  await page.locator("input[name='line-0-description']").first().fill(`Quick add ${stamp}`);
  const chosen = await select.inputValue();

  // An invoice always opens with a customer chosen, so there is no empty row:
  // "+ New customer…" is the first thing in the list.
  await pickerBox(page, "customerId").click();
  await expect(pickerList(page).getByRole("option").first()).toHaveText(
    "+ New customer…",
  );
  await pickerList(page).getByRole("option", { name: "+ New customer…" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "New customer" })).toBeVisible();
  // The customer it opened on is still the one selected.
  await expect(select).toHaveValue(chosen);

  await dialog.locator("input").first().fill(customer);
  await dialog.getByRole("button", { name: "Add customer" }).click();

  await expect(page.getByText(`${customer} added and selected.`)).toBeVisible();
  // The sales screens name the currency, so it is never a surprise on the
  // document: the new one reads the same way as the rest of the list.
  await expect(select.locator("option:checked")).toHaveText(`${customer} (PHP)`);
  await expect(page).toHaveURL(/\/invoices\/new/);
  await expect(page.locator("input[name='line-0-description']").first()).toHaveValue(
    `Quick add ${stamp}`,
  );
});

test("the same customer on a sales receipt, where the list has no currencies", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/sales-receipts/new");

  const select = page.locator("select[name='customerId']");
  await openQuickAdd(page, "customerId", "customer");
  const dialog = page.locator("dialog[open]");
  await dialog.locator("input").first().fill(customer);
  await dialog.getByRole("button", { name: "Add customer" }).click();

  // Added on the invoice screen a moment ago: one customer, not two.
  await expect(page.getByText(/was already on the list, so that one is selected/)).toBeVisible();
  await expect(select.locator("option", { hasText: customer })).toHaveCount(1);
  await expect(select.locator("option:checked")).toHaveText(customer);
});
