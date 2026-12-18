import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * A party's record has two faces (SPEC §6): what we have had from them, which
 * is why anybody clicks a name, and the fields that describe them. The tab is
 * in the address, so the one being read survives a reload and a save.
 */
const PAGES = [
  {
    label: "vendor",
    list: "/vendors",
    prefix: "/vendors/",
    billed: "Total billed",
    documents: /\/(expenses|work-orders|bill-payments)\/[a-z0-9]+/,
  },
  {
    label: "consultant",
    list: "/consultants",
    prefix: "/consultants/",
    billed: "Total billed",
    documents: /\/(expenses|work-orders|bill-payments)\/[a-z0-9]+/,
  },
  // The customer side of the same screen: same tabs, same filter, same
  // export — and the three figures across the top read the other way round,
  // because a customer is invoiced rather than billing us.
  {
    label: "customer",
    list: "/customers",
    prefix: "/customers/",
    billed: "Total invoiced",
    documents: /\/(invoices|sales-orders|payments)\/[a-z0-9]+/,
  },
];

const NAME_FIELD = { role: "textbox" as const, name: "Name", exact: true };

for (const subject of PAGES) {
  test(`a ${subject.label}'s transactions open first, filter by period and export`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signIn(page, "owner@example.com");

    await page.goto(subject.list);
    // The first link to a record, not the "New …" link beside it.
    await page
      .locator(`main a[href^='${subject.prefix}']:not([href$='/new'])`)
      .first()
      .click();

    // Transactions is what the page opens on.
    await expect(page.getByRole("tab", { name: /Transactions/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByText(subject.billed)).toBeVisible();
    await expect(page.getByRole(NAME_FIELD.role, NAME_FIELD)).toHaveCount(0);

    // The way into a document is its reference, never its date.
    const dates = page.locator("tbody td:first-child a");
    await expect(dates).toHaveCount(0);
    const firstLink = page.locator("tbody a").first();
    if (await firstLink.count()) {
      await firstLink.click();
      // The document itself opens — an expense, a work order, a payment —
      // never the list it happens to be on.
      await expect(page).toHaveURL(subject.documents);
      await expect(page.locator("h1")).toBeVisible();
      await page.goBack();
    }

    // A period narrows the rows, and says so in the address. Picking a named
    // period submits at once, and the dates come back filled in with what it
    // resolved to — so the boxes always belong to the period above them.
    await page.selectOption("select[name='period']", "year");
    await expect(page).toHaveURL(/period=year/);
    await expect(page.locator("input[name='from']")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await expect(page.locator("input[name='to']")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);

    // And the same view comes out as a spreadsheet.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export to Excel" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^Transactions-.*\.xlsx$/);

    // Details is a deliberate click away, and still holds the form.
    await page.getByRole("tab", { name: "Details" }).click();
    await expect(page).toHaveURL(/tab=details/);
    await expect(page.getByRole(NAME_FIELD.role, NAME_FIELD)).toBeVisible();
  });
}
