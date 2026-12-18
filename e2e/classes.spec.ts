import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Classes end to end (SPEC §12.1 extension).
 *
 * What only a browser can answer here: whether the optional Class column
 * actually appears on the forms once a class exists, whether a figure typed
 * into it reaches the right column of the report, and whether that column's
 * total still ties to the ordinary Profit & Loss. The arithmetic itself is
 * proved in `tests/classes.test.ts`; this is the wiring between the form, the
 * ledger and the report.
 *
 * Runs against the shared dev database like every spec here, so the class it
 * opens is named per run and the figures are read off the page rather than
 * assumed — an earlier run has already posted into these books.
 */

const STAMP = Date.now().toString().slice(-6);
const CLASS_NAME = `E2E branch ${STAMP}`;
const CLASS_CODE = `E${STAMP}`;
const LABEL = `${CLASS_CODE} — ${CLASS_NAME}`;

/**
 * Every money figure in a row, in order, as numbers.
 *
 * Read off the row's text rather than cell by cell: the statements put an
 * empty cell at the end of some rows and a percentage beside the net on
 * others, so "the first cell" is not reliably "the first figure".
 */
const figures = (text: string): number[] =>
  [...text.matchAll(/-?[\d,]+\.\d{2}/g)].map((match) => Number(match[0].replace(/,/g, "")));

test("a class is opened, coded to, and read back off the report", async ({ page }) => {
  await signIn(page, "owner@example.com");

  // ---- Open one ------------------------------------------------------
  await page.goto("/classes");
  await page.getByLabel(/^name/i).fill(CLASS_NAME);
  await page.locator("input[name='code']").fill(CLASS_CODE);
  await page.getByRole("button", { name: /add class/i }).click();
  await expect(page.getByRole("link", { name: CLASS_NAME })).toBeVisible();

  // ---- The forms grow the column -------------------------------------
  await page.goto("/expenses/new");
  const picker = page.locator("select[name='line-0-classId']");
  await expect(picker).toBeVisible();
  // Optional, and it says so rather than opening blank.
  await expect(picker.locator("option").first()).toHaveText("None");

  // ---- Code a direct expense to it ------------------------------------
  const reference = `E2E-CLASS-${STAMP}`;
  await page.locator("input[name='description']").fill(`Class check ${STAMP}`);
  await page.locator("input[name='reference']").fill(reference);
  await page.locator("input[name='line-0-description']").fill("The whole of it");
  await page.locator("input[name='line-0-amount']").fill("1234.00");
  await picker.selectOption({ label: LABEL });
  await page.getByRole("button", { name: /^record/i }).click();
  await expect(page).toHaveURL(/\/expenses\/[a-z0-9]+\?saved=1/);

  // ---- And it is one column of the report ------------------------------
  await page.goto("/reports/profit-loss-by-class?period=year");
  const header = page.getByRole("columnheader", { name: new RegExp(CLASS_NAME) });
  await expect(header).toBeVisible();
  // Unclassified is a column of its own, not a hidden remainder.
  await expect(
    page.getByRole("columnheader", { name: "Unclassified" }),
  ).toBeVisible();

  // The new class's column, by its position among the headers.
  // Compared case-blind: the header row is styled `uppercase`, and innerText
  // reports what is rendered rather than what is in the markup.
  const headers = await page.locator("thead th").allInnerTexts();
  const index = headers.findIndex((text) =>
    text.toUpperCase().includes(CLASS_NAME.toUpperCase()),
  );
  expect(index).toBeGreaterThan(0);

  const netRow = page.locator("tbody tr").filter({ hasText: "Net income" }).first();
  const net = figures(await netRow.innerText());
  // One figure per column, the row header being a <th>: the class columns in
  // order, then Unclassified, then the total.
  expect(net).toHaveLength(headers.length - 1);

  // A cost of 1,234 and nothing else was coded to this class, so its net
  // income is that much in the red.
  expect(net[index - 1]).toBeCloseTo(-1234, 2);

  // ---- The total still ties to the ordinary P&L ------------------------
  const byClassTotal = net[net.length - 1];
  expect(net.slice(0, -1).reduce((sum, value) => sum + value, 0)).toBeCloseTo(
    byClassTotal,
    2,
  );

  await page.goto("/reports/profit-loss?period=year");
  const plainRow = page.locator("tbody tr").filter({ hasText: "Net income" }).first();
  expect(figures(await plainRow.innerText())[0]).toBeCloseTo(byClassTotal, 2);
});

/**
 * A recurring template's own coding, and the bug that only a browser finds.
 *
 * This page renders one form for both "new" and "edit", and its fields are
 * uncontrolled. Without a key on the form React reuses the same DOM nodes
 * across a client-side navigation: the text inputs reset, because their value
 * attribute changes, but a `<select>` does not — so clicking Edit kept
 * whatever account and class had been chosen before, and saving without
 * touching either silently recoded the template. Nothing server-side can see
 * that, which is why it is tested here.
 */
test("a recurring bill template keeps its class, and Edit opens on it", async ({ page }) => {
  await signIn(page, "owner@example.com");

  const name = `E2E rent ${STAMP}`;
  await page.goto("/classes");
  const existing = page.getByRole("link", { name: CLASS_NAME });
  if ((await existing.count()) === 0) {
    await page.getByLabel(/^name/i).fill(CLASS_NAME);
    await page.locator("input[name='code']").fill(CLASS_CODE);
    await page.getByRole("button", { name: /add class/i }).click();
    await expect(existing).toBeVisible();
  }

  await page.goto("/expenses/recurring");
  const classPicker = page.locator("select[name='classId']");
  await expect(classPicker).toBeVisible();

  await page.locator("input[name='name']").fill(name);
  await page.locator("input[name='startDate']").fill("2027-01-01");
  await page.locator("input[name='amount']").fill("4321.00");
  await page.locator("input[name='description']").fill(`Rent ${STAMP}`);
  await page.locator("input[name='reference']").fill(`E2E-RENT-${STAMP}`);
  await page.locator("select[name='vendorId']").selectOption({ index: 1 });
  const account = page.locator("select[name='expenseAccountId']");
  // The second account in the chart, so it is not whatever the form opens on.
  await account.selectOption({ index: 1 });
  const chosenAccount = await account.locator("option:checked").innerText();
  await classPicker.selectOption({ label: LABEL });
  await page.getByRole("button", { name: /^save$/i }).first().click();
  await expect(page).toHaveURL(/saved=1/);

  // The list says what it is coded to, without opening anything.
  const row = page.locator("tbody tr").filter({ hasText: name }).first();
  await expect(row).toContainText(LABEL);

  // ---- And Edit opens on that coding, not on the blank form's -----------
  await row.getByRole("link", { name: /edit/i }).click();
  await expect(page).toHaveURL(/edit=/);
  await expect(page.locator("input[name='name']")).toHaveValue(name);
  await expect(account.locator("option:checked")).toHaveText(chosenAccount);
  await expect(classPicker.locator("option:checked")).toHaveText(LABEL);
});
