import { expect, test } from "@playwright/test";
import { signIn, pickParty } from "./helpers";

/**
 * The synced-files queue end to end (SPEC §8.2 extension).
 *
 * What only a browser can answer: whether an uploaded file actually lands in
 * For review, whether Record turns it into a real direct expense and moves the
 * row to Accepted with a link to that expense, and whether Reject and Put back
 * move it between the other two without losing it. The reading itself is not
 * exercised — it is a call to someone else's model, and in these books it is
 * usually switched off, which is exactly the case the screen has to work in:
 * an unread file is still a file somebody can code by hand.
 *
 * Runs against the shared dev database like every spec here, so the amount is
 * stamped per run and the rows are found by that stamp rather than by
 * position.
 */

const STAMP = Date.now().toString().slice(-6);
// A real 1×1 PNG. The queue stores whatever it is given; it does not have to
// look like a receipt for the screen to be testable.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("a receipt is uploaded, reviewed, recorded, and found again under Accepted", async ({
  page,
}) => {
  await signIn(page, "owner@example.com");
  await page.goto("/receipts");

  // The tab is the one the user asked for, and it is the default.
  await expect(page.getByRole("link", { name: "Synced files" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("link", { name: /^For review/ })).toHaveAttribute(
    "aria-current",
    "page",
  );

  // ---- Upload ---------------------------------------------------------
  await page.locator("input[name='photos']").setInputFiles({
    name: `e2e-receipt-${STAMP}.png`,
    mimeType: "image/png",
    buffer: PIXEL,
  });
  await page.getByRole("button", { name: "Upload" }).click();
  await page.waitForTimeout(2500);

  // The row is here, named after the file since nothing read a description.
  const row = page.locator("li", { hasText: `e2e-receipt-${STAMP}.png` }).first();
  await expect(row).toBeVisible();

  // ---- Record ----------------------------------------------------------
  await row.getByRole("link", { name: "Review" }).click();
  await page.waitForTimeout(1500);

  // The file and the form, side by side on one screen.
  await expect(page.getByRole("heading", { name: "Record this as an expense" })).toBeVisible();
  await expect(page.locator(`img[src="/receipts/"][alt^="Receipt:"], img[alt^="Receipt:"]`).first()).toBeVisible();

  const amount = `${STAMP}.00`;
  await page.locator("input[name='description']").fill(`E2E synced receipt ${STAMP}`);
  await page.locator("input[name='reference']").fill(`SYNC-${STAMP}`);
  // The same multi-line coding editor every other expense screen uses.
  await page.locator("input[name='line-0-amount']").fill(amount);
  // A vendor is required on this form as on every other expense screen; the
  // sweep suggests one when it recognises the file, and this one it does not.
  await pickParty(page);

  // A direct expense says what it was paid from; a bill says when it is due,
  // and the Paid from field is gone rather than disabled.
  await expect(page.locator("select[name='paymentAccountId']")).toBeVisible();
  await page.locator("select[name='kind']").selectOption("BILL");
  await expect(page.locator("select[name='paymentAccountId']")).toHaveCount(0);
  await expect(page.locator("input[name='dueDate']")).toBeVisible();
  await page.locator("select[name='kind']").selectOption("DIRECT");
  await expect(page.locator("input[name='dueDate']")).toHaveCount(0);
  await expect(page.locator("select[name='paymentAccountId']")).toBeVisible();
  // Whatever the chart offers; the point is that Record posts what is on the
  // form, not which account was picked.
  await page.getByRole("button", { name: "Record" }).click();
  await page.waitForTimeout(3000);

  // ---- Accepted --------------------------------------------------------
  await expect(page.getByRole("link", { name: /^Accepted/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // Still titled by its filename — nothing read a description off it, and the
  // row says what it knows rather than borrowing the description typed on the
  // form. What marks it as done is the reference of the expense it became.
  const accepted = page.locator("li", { hasText: `e2e-receipt-${STAMP}.png` }).first();
  await expect(accepted).toBeVisible();
  await expect(accepted).toContainText(`Recorded as SYNC-${STAMP}`);

  // And it goes to a real expense that carries the figure.
  await accepted.getByRole("link", { name: "Open the expense" }).click();
  await page.waitForTimeout(2000);
  await expect(page.locator("body")).toContainText(`SYNC-${STAMP}`);
  await expect(page.locator("body")).toContainText(
    Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2 }),
  );

  // ---- It is no longer waiting -----------------------------------------
  await page.goto("/receipts");
  await expect(
    page.locator("li", { hasText: `e2e-receipt-${STAMP}.png` }),
  ).toHaveCount(0);
});

test("a receipt is rejected and put back, and a PDF is accepted", async ({ page }) => {
  await signIn(page, "owner@example.com");
  await page.goto("/receipts");

  // A PDF goes in as readily as a photograph — half of what a supplier hands
  // over is one.
  const name = `e2e-reject-${STAMP}.pdf`;
  await page.locator("input[name='photos']").setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% e2e placeholder\n"),
  });
  await page.getByRole("button", { name: "Upload" }).click();
  await page.waitForTimeout(2500);

  const row = page.locator("li", { hasText: name }).first();
  await expect(row).toBeVisible();

  // ---- Reject ----------------------------------------------------------
  await row.getByRole("link", { name: "Review" }).click();
  await page.waitForTimeout(1500);
  // A PDF previews in a frame rather than an img.
  await expect(page.locator("iframe").first()).toBeVisible();
  await page.locator("input[name='reason']").fill("Not an expense, e2e");
  await page.getByRole("button", { name: "Reject" }).click();
  await page.waitForTimeout(2500);

  await expect(page.getByRole("link", { name: /^Rejected/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const rejected = page.locator("li", { hasText: name }).first();
  await expect(rejected).toBeVisible();
  await expect(rejected).toContainText("Not an expense, e2e");

  // ---- Put back --------------------------------------------------------
  await rejected.getByRole("button", { name: "Put back" }).click();
  await page.waitForTimeout(2500);

  await expect(page.getByRole("link", { name: /^For review/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator("li", { hasText: name }).first()).toBeVisible();
});
