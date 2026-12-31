import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Typing into a picker to find a row (SPEC §3 extension).
 *
 * A chart of accounts runs to a hundred rows and a vendor list to several
 * hundred, and a dropdown only ever jumped to the first letter. What is worth
 * a browser test is the part a person does: type a word, see what contains it,
 * choose without reaching for the mouse — and the form posting the id behind
 * the name afterwards.
 */
const stamp = Date.now().toString(36).toUpperCase();

const box = (field: string) => `select[name='${field}'] + input`;

test("typing narrows an account picker to what contains the word", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/banking/deposit");

  const account = page.locator(box("line-0-accountId"));
  await account.waitFor({ state: "attached" });
  await account.click();

  const rows = page.locator("ul[role='listbox'] [role='option']");
  const all = await rows.count();
  expect(all).toBeGreaterThan(10);

  // The word is in the middle of the name, not at the start of it.
  await account.fill("loan");
  const found = await rows.allInnerTexts();
  expect(found.length).toBeGreaterThan(0);
  expect(found.length).toBeLessThan(all);
  for (const row of found) expect(row.toLowerCase()).toContain("loan");

  // A number finds its account too.
  await account.fill("1050");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveText(/Undeposited Funds/);

  // And a word that is nowhere says so rather than showing an empty box.
  await account.fill("zzqq");
  await expect(page.getByText(/Nothing matches/)).toBeVisible();
});

test("a row chosen from the list is what the form posts", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/banking/deposit");

  const account = page.locator(box("line-0-accountId"));
  await account.waitFor({ state: "attached" });
  await account.click();
  await account.fill("undeposited");
  // Down to the first match, then Enter: no mouse, which is how a keyboard
  // user gets through a line.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(account).toHaveValue(/Undeposited Funds/);

  await page.locator("input[name='line-0-description']").fill(`Search pick ${stamp}`);
  await page.locator("input[name='line-0-amount']").fill("250.00");
  await page.getByRole("button", { name: "Record deposit" }).click();

  await expect(page).toHaveURL(/\/journal\/[a-z0-9]{20,}\?deposit=1/);
  const rows = page.locator("table tbody tr");
  await expect(rows.filter({ hasText: "Undeposited Funds" })).toHaveCount(1);
});

test("the vendor picker finds a name by a word inside it", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/expenses/new?tab=direct");

  const vendor = page.locator(box("vendorId"));
  await vendor.waitFor({ state: "attached" });
  // Whatever this book's vendors are called, a word from the middle of one of
  // them has to find it.
  const names = await page
    .locator("select[name='vendorId'] option")
    .evaluateAll((options) =>
      options.map((option) => option.textContent?.trim() ?? "").filter(Boolean),
    );
  const sample = names.find((name) => name.split(/\s+/).length > 1 && !/Select/.test(name));
  expect(sample).toBeTruthy();
  const word = sample!.split(/\s+/)[1];

  await vendor.click();
  await vendor.fill(word);
  const rows = page.locator("ul[role='listbox'] [role='option']");
  await expect(rows.filter({ hasText: sample! })).toHaveCount(1);
  // "+ New vendor…" stays put while the names narrow: it is an action, not a
  // row that could be searched away.
  await expect(rows.first()).toHaveText("+ New vendor…");
});
