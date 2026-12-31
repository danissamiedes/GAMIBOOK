import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Reports by email, on a schedule (SPEC §12).
 *
 * Worth a browser for two reasons. The form is where a wrong address gets
 * typed, so the validation has to be real rather than hopeful. And the list
 * has to print the recipients in full — the whole safeguard on a job that
 * mails figures out of the building is that somebody can read who gets them.
 */
test("a report schedule names its recipients in full and can be paused", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));

  await signIn(page, "owner@example.com");
  await page.goto("/reports/schedules");
  await expect(page.getByRole("heading", { name: "Scheduled reports" })).toBeVisible();

  const stamp = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  const name = `E2E pack ${stamp}`;
  const to = `owner-${stamp}@example.com`;
  const cc = `accountant-${stamp}@example.com`;

  // A typo first: the form must say so rather than saving a schedule that
  // mails nothing and reports success.
  await page.locator('input[name="name"]').fill(name);
  await page.locator('textarea[name="to"]').fill("not-an-address");
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText("Not an email address: not-an-address")).toBeVisible({
    timeout: 15000,
  });

  await page.locator('input[name="name"]').fill(name);
  await page.locator('select[name="periodKey"]').selectOption("lastMonth");
  await page.locator('textarea[name="to"]').fill(to);
  await page.locator('textarea[name="cc"]').fill(cc);
  await page.getByRole("button", { name: "Save schedule" }).click();

  const row = page.locator("tbody tr").filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 15000 });
  // Printed, not counted.
  await expect(row).toContainText(to);
  await expect(row).toContainText(cc);
  await expect(row).toContainText("Profit & Loss, Balance Sheet");
  await expect(row).toContainText("Monthly on the 1st");
  await expect(row).toContainText("Never run");

  await row.getByRole("button", { name: "Pause" }).click();
  await expect(page.locator("tbody tr").filter({ hasText: name })).toContainText("Paused", {
    timeout: 15000,
  });

  // Tidy up after itself: this screen is a list of things that send mail.
  await page.locator("tbody tr").filter({ hasText: name }).getByRole("button", { name: "Delete" }).click();
  await expect(page.locator("tbody tr").filter({ hasText: name })).toHaveCount(0, {
    timeout: 15000,
  });

  expect(errors).toEqual([]);
});

/** The aging reports now export, which they could not before. */
test("both aging reports export as Excel and PDF", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");

  for (const report of ["ar-aging", "ap-aging"]) {
    await page.goto(`/reports/${report}`);
    await expect(page.getByRole("button", { name: "Export to Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "PDF", exact: true })).toBeVisible();

    const workbook = await page.request.get(`/reports/${report}/xlsx`);
    expect(workbook.status()).toBe(200);
    expect(workbook.headers()["content-type"]).toContain("spreadsheetml.sheet");
    // A real .xlsx is a zip, so it starts "PK".
    expect((await workbook.body()).subarray(0, 2).toString()).toBe("PK");

    const pdf = await page.request.get(`/reports/${report}/pdf`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");
  }
});
