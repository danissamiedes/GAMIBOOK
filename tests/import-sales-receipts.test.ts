import { beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  buildSalesReceiptTemplateWorkbook,
  commitSalesReceiptChunk,
  readSalesReceiptSheet,
  stageSalesReceiptImport,
  validateSalesReceiptRows,
} from "@/lib/imports/sales-receipts";
import { arAging } from "@/lib/invoices/aging";
import { salesByCustomer } from "@/lib/reports/sales-by-customer";
import { trialBalance } from "@/lib/ledger/reports";
import { resetStorage } from "@/lib/storage";
import { makeCompanyWithChart, makeUser, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * Importing a month of sales receipts (SPEC §8.3).
 *
 * The expense import's shape from the other side: income rather than cost,
 * a customer rather than a payee, money arriving rather than leaving. What
 * these assert is the thing the sheet is actually for — a sale paid on the
 * spot becomes a numbered document that never shows as owing, appears in
 * Sales by customer, and leaves the books balanced.
 */

/** DATE | NUM | CUSTOMER | DESCRIPTION | AMOUNT | ACCOUNT | DEPOSITED TO | LINK TO FILE */
type SheetRow = [string, string, string, string, string | number, string, string, string];

async function workbook(
  rows: SheetRow[],
  options: { sheetName?: string; headers?: string[] } = {},
): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(options.sheetName ?? "SALES RECEIPTS");
  sheet.addRow(
    options.headers ?? [
      "DATE",
      "NUM",
      "CUSTOMER",
      "DESCRIPTION",
      "AMOUNT",
      "ACCOUNT",
      "DEPOSITED TO",
      "LINK TO FILE",
    ],
  );
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await book.xlsx.writeBuffer());
}

const ROWS: SheetRow[] = [
  ["7/5/2025", "OR-1001", "WALK-IN", "Two sacks of cement", "1,200.00", "Sales", "", "or-1001.pdf"],
  ["7/12/2025", "OR-1002", "THE PICKLE FARM", "Bookkeeping, July", "8,500.00", "Service Income", "", ""],
  ["7/20/2025", "OR-1003", "WALK-IN", "One sack of cement", "600.00", "Sales", "", ""],
];

let fixture: Fixture;
let owner: Awaited<ReturnType<typeof makeUser>>;

beforeEach(async () => {
  await resetDatabase();
  resetStorage();
  fixture = await makeCompanyWithChart("BOOKKEEPING POINT");
  owner = await makeUser("OWNER", fixture.company.id);
});

const customer = (name: string) =>
  prisma.customer.create({
    data: { companyId: fixture.company.id, name, emails: [], defaultCurrency: "PHP" },
  });

/** The accounts this sheet's categories are mapped onto. */
const mapping = () => ({
  Sales: fixture.code("4000").id,
  "Service Income": fixture.code("4100").id,
});

const stage = async (rows: SheetRow[] = ROWS) =>
  stageSalesReceiptImport({
    companyId: fixture.company.id,
    fileName: "sales-receipts-july.xlsx",
    bytes: await workbook(rows),
    userId: owner.id,
  });

const commit = (batchId: string, over: Record<string, unknown> = {}) =>
  commitSalesReceiptChunk({
    companyId: fixture.company.id,
    batchId,
    accountMap: mapping(),
    // Cash on hand: where a sale paid on the spot lands.
    depositAccountId: fixture.code("1010").id,
    userId: owner.id,
    ...over,
  });

describe("reading the sheet", () => {
  it("labels the columns, whatever they are called", async () => {
    const sheet = await readSalesReceiptSheet({
      bytes: await workbook(ROWS, {
        headers: [
          "Receipt Date",
          "OR No",
          "Sold To",
          "Particulars",
          "Amount Received",
          "Income Account",
          "Bank Account",
          "Attachment",
        ],
      }),
      fileName: "x.xlsx",
    });

    expect(sheet.missingRequired).toEqual([]);
    expect(sheet.rows).toHaveLength(3);
    expect(sheet.rows[0].values.num).toBe("OR-1001");
    expect(sheet.rows[0].values.customer).toBe("WALK-IN");
  });

  it("refuses a sheet with no customer column, at the upload", async () => {
    // The sale is recorded as an invoice, and an invoice has a customer.
    // Caught here rather than row by row halfway through a commit that has
    // already posted forty.
    const bytes = await workbook(ROWS, {
      headers: ["DATE", "NUM", "DESCRIPTION", "AMOUNT", "ACCOUNT", "DEPOSITED TO", "LINK TO FILE", "X"],
    });
    await expect(
      stageSalesReceiptImport({ companyId: fixture.company.id, fileName: "x.xlsx", bytes }),
    ).rejects.toThrow(/missing required columns: CUSTOMER/i);
  });
});

describe("what the preview makes of it", () => {
  it("lists the names it does not know, and plans their rows anyway", async () => {
    await customer("THE PICKLE FARM");
    const staged = await stage();

    // A walk-in is a fact about the sale, not a decision to weigh, so the
    // row is ready — but the name is listed so a typo can be caught.
    expect(staged.validation.newCustomers).toEqual([{ name: "WALK-IN", rowCount: 2 }]);
    expect(staged.validation.errorCount).toBe(0);
    expect(staged.validation.mappableCount).toBe(3);
  });

  it("holds those rows back when somebody unticks the box", async () => {
    await customer("THE PICKLE FARM");
    const staged = await stage();
    const after = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: staged.sheet.rows,
      accountMap: mapping(),
      createCustomers: false,
    });

    expect(after.validCount).toBe(1);
    // Still not damage: the question is answerable by ticking the box again.
    expect(after.errorCount).toBe(0);
    const theirs = after.rows.find((row) => row.rowNumber === 2);
    expect(theirs?.issues[0]).toMatchObject({ code: "unknownCustomer" });
  });

  it("matches a customer whose name is spelled with different spacing", async () => {
    const farm = await customer("THE PICKLE FARM");
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([
            ["7/5/2025", "OR-1", "the  pickle farm", "Bookkeeping", "1000.00", "Sales", "", ""],
          ]),
          fileName: "x.xlsx",
        })
      ).rows,
      accountMap: mapping(),
    });

    expect(validation.newCustomers).toEqual([]);
    expect(validation.rows[0].planned?.customerId).toBe(farm.id);
  });

  it("refuses a row with no customer at all", async () => {
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([["7/5/2025", "OR-1", "", "Cement", "1000.00", "Sales", "", ""]]),
          fileName: "x.xlsx",
        })
      ).rows,
      accountMap: mapping(),
    });

    expect(validation.errorCount).toBe(1);
    expect(validation.rows[0].issues[0].message).toMatch(/has to say who paid/i);
  });

  it("refuses a row with no receipt number", async () => {
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([["7/5/2025", "", "WALK-IN", "Cement", "1000.00", "Sales", "", ""]]),
          fileName: "x.xlsx",
        })
      ).rows,
      accountMap: mapping(),
    });
    expect(validation.rows[0].issues.some((issue) => issue.column === "num")).toBe(true);
  });

  it("refuses a refund dressed as a receipt", async () => {
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([["7/5/2025", "OR-1", "WALK-IN", "Returned", "-500.00", "Sales", "", ""]]),
          fileName: "x.xlsx",
        })
      ).rows,
      accountMap: mapping(),
    });
    expect(validation.rows[0].issues[0].message).toMatch(/more than zero/i);
  });

  it("holds back a category nobody has mapped, without calling the row broken", async () => {
    const staged = await stage();
    // Nothing is mapped: the sheet's own words match no account.
    const first = staged.validation.rows[0];
    expect(first.planned).toBeNull();
    expect(first.issues[0]).toMatchObject({ code: "unmappedAccount" });
    expect(staged.validation.errorCount).toBe(0);
    expect(staged.validation.total.toFixed(2)).toBe("10300.00");
  });
});

describe("where the money went", () => {
  const MIXED: SheetRow[] = [
    ["7/5/2025", "OR-2001", "WALK-IN", "Cement", "1,200.00", "Sales", "Cash on Hand", ""],
    ["7/6/2025", "OR-2002", "WALK-IN", "Cement", "900.00", "Sales", "Bank", ""],
    ["7/7/2025", "OR-2003", "WALK-IN", "Cement", "600.00", "Sales", "", ""],
  ];

  it("reads a row's own account, maps an unfamiliar word, and falls back when blank", async () => {
    const staged = await stageSalesReceiptImport({
      companyId: fixture.company.id,
      fileName: "mixed.xlsx",
      bytes: await workbook(MIXED),
    });

    // "Cash on Hand" is an account's own name and needs no mapping. "Bank" is
    // this book's word for something and is listed to be mapped, counted as a
    // question rather than as damage.
    expect(staged.validation.depositCategories).toEqual([
      { category: "Cash on Hand", rowCount: 1, accountId: fixture.code("1010").id, accountLabel: "1010 Cash on Hand" },
      { category: "Bank", rowCount: 1, accountId: null, accountLabel: null },
    ]);
    expect(staged.validation.blankDepositCount).toBe(1);
    expect(staged.validation.errorCount).toBe(0);

    await commit(staged.batchId, {
      depositMap: { Bank: fixture.code("1000").id },
      // The blank row falls back on this.
      depositAccountId: fixture.code("1010").id,
    });

    const payments = await prisma.payment.findMany({ orderBy: { reference: "asc" } });
    expect(payments.map((payment) => payment.depositAccountId)).toEqual([
      fixture.code("1010").id,
      fixture.code("1000").id,
      fixture.code("1010").id,
    ]);
  });

  it("needs no file-wide answer when every row says where it went", async () => {
    const staged = await stageSalesReceiptImport({
      companyId: fixture.company.id,
      fileName: "all-stated.xlsx",
      bytes: await workbook(MIXED.slice(0, 2)),
    });
    expect(staged.validation.blankDepositCount).toBe(0);

    // No depositAccountId at all, and it still imports.
    const progress = await commitSalesReceiptChunk({
      companyId: fixture.company.id,
      batchId: staged.batchId,
      accountMap: mapping(),
      depositMap: { Bank: fixture.code("1000").id },
    });
    expect(progress).toMatchObject({ imported: 2, done: true });
  });

  it("refuses the file when a row would fall back on an answer nobody gave", async () => {
    const staged = await stageSalesReceiptImport({
      companyId: fixture.company.id,
      fileName: "one-blank.xlsx",
      bytes: await workbook(MIXED),
    });

    await expect(
      commitSalesReceiptChunk({
        companyId: fixture.company.id,
        batchId: staged.batchId,
        accountMap: mapping(),
        depositMap: { Bank: fixture.code("1000").id },
      }),
    ).rejects.toThrow(/deposited into/i);
    expect(await prisma.invoice.count()).toBe(0);
  });

  it("will not take an account money cannot be deposited into", async () => {
    // 4000 is income. Naming it here is a question to answer, not a posting
    // to make: the money has to land somewhere it can land.
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([
            ["7/5/2025", "OR-1", "WALK-IN", "Cement", "1000.00", "Sales", "Consulting Income", ""],
          ]),
          fileName: "x.xlsx",
        })
      ).rows,
      accountMap: mapping(),
    });

    expect(validation.rows[0].planned).toBeNull();
    expect(validation.rows[0].issues[0]).toMatchObject({
      code: "unmappedDeposit",
      column: "depositAccount",
    });
    expect(validation.errorCount).toBe(0);
  });

  it("takes a line coded outside income, the way the form does", async () => {
    // A deposit taken is owed back rather than earned (SPEC §8.3). The sheet
    // may say so, because the receipt form lets somebody say so, and a sheet
    // that refused what the form accepts would be two rules for one document.
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([
            ["7/5/2025", "OR-1", "WALK-IN", "Locker deposit", "1000.00", "Accrued Liabilities", "", ""],
          ]),
          fileName: "x.xlsx",
        })
      ).rows,
    });

    expect(validation.rows[0].issues).toHaveLength(0);
    expect(validation.rows[0].planned?.accountId).toBe(fixture.code("2300").id);
  });

  it("still keeps the control accounts out of reach", async () => {
    // A/R and A/P are the aging reports (SPEC §4.2): every movement in them
    // has to come from the document that caused it, so no line may name one.
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (
        await readSalesReceiptSheet({
          bytes: await workbook([
            ["7/5/2025", "OR-1", "WALK-IN", "Cement", "1000.00", "Accounts Receivable", "", ""],
          ]),
          fileName: "x.xlsx",
        })
      ).rows,
    });

    expect(validation.rows[0].planned).toBeNull();
    expect(validation.rows[0].issues[0]).toMatchObject({ code: "unmappedAccount" });
    expect(validation.rows[0].issues[0].message).toMatch(/no account matches/i);
  });

  it("remembers the deposit mapping too", async () => {
    const staged = await stageSalesReceiptImport({
      companyId: fixture.company.id,
      fileName: "mixed.xlsx",
      bytes: await workbook(MIXED),
    });
    await commit(staged.batchId, {
      depositMap: { Bank: fixture.code("1000").id },
      depositAccountId: fixture.code("1010").id,
    });

    const bank = await prisma.account.findUniqueOrThrow({
      where: { id: fixture.code("1000").id },
    });
    expect(bank.importAliases).toContain("Bank");
  });
});

describe("the downloadable template", () => {
  it("reads back through the parser it was built from", async () => {
    // The point of generating it from the column definitions: a template
    // nobody can upload is worse than no template at all.
    const bytes = await buildSalesReceiptTemplateWorkbook({
      customers: [{ name: "THE PICKLE FARM" }],
      accounts: [{ code: "4000", name: "Consulting Income" }],
      depositAccounts: [{ code: "1010", name: "Cash on Hand" }],
    });

    const sheet = await readSalesReceiptSheet({ bytes, fileName: "template.xlsx" });
    expect(sheet.missingRequired).toEqual([]);
    expect(sheet.unmatchedHeaders).toEqual([]);
    expect(sheet.rows).toHaveLength(2);

    // And its example rows are rows the importer accepts as they stand.
    const validation = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: sheet.rows,
      accountMap: { "Consulting Income": fixture.code("4000").id },
    });
    expect(validation.errorCount).toBe(0);
    expect(validation.validCount).toBe(2);
  });
});

describe("committing", () => {
  it("records each row as a sale settled the same day", async () => {
    const staged = await stage();
    const progress = await commit(staged.batchId);
    expect(progress).toMatchObject({ imported: 3, remaining: 0, done: true, failed: [] });

    const invoices = await prisma.invoice.findMany({ orderBy: { memo: "asc" } });
    expect(invoices).toHaveLength(3);
    for (const invoice of invoices) {
      // Issued, numbered, and paid in full on the day of the sale.
      expect(invoice.status).toBe("PAID");
      expect(invoice.invoiceNumber).not.toBeNull();
      expect(invoice.balanceDue.toFixed(2)).toBe("0.00");
      expect(invoice.dueDate.toISOString()).toBe(invoice.issueDate.toISOString());
    }
    expect(invoices[0].memo).toBe("Receipt OR-1001");

    // The money is in cash, the books balance, and nothing is receivable.
    const payments = await prisma.payment.findMany({ orderBy: { reference: "asc" } });
    expect(payments).toHaveLength(3);
    expect(payments[0].reference).toBe("OR-1001");
    expect(payments[0].method).toBe("CASH");
    expect(payments[0].depositAccountId).toBe(fixture.code("1010").id);

    const tb = await trialBalance({ companyId: fixture.company.id, asOf: new Date("2025-12-31") });
    expect(tb.totalDebit.toFixed(2)).toBe(tb.totalCredit.toFixed(2));
    const aging = await arAging({ companyId: fixture.company.id, asOf: new Date("2025-12-31") });
    expect(aging.totals.total.toFixed(2)).toBe("0.00");
  });

  it("puts the sale where Sales by customer can see it", async () => {
    // The whole reason a receipt is an invoice rather than a journal entry:
    // that report reads invoices, not the ledger.
    const staged = await stage();
    await commit(staged.batchId);

    const report = await salesByCustomer({
      companyId: fixture.company.id,
      from: new Date("2025-07-01"),
      to: new Date("2025-07-31"),
    });
    const walkIn = report.rows.find((row) => row.customerName === "WALK-IN");
    expect(walkIn?.invoiceCount).toBe(2);
    expect(walkIn?.invoiced.toFixed(2)).toBe("1800.00");
    expect(walkIn?.outstanding.toFixed(2)).toBe("0.00");
  });

  it("credits each row to the income account its category was mapped to", async () => {
    const staged = await stage();
    await commit(staged.batchId);

    const service = await prisma.invoice.findFirstOrThrow({
      where: { memo: "Receipt OR-1002" },
      include: { lines: true },
    });
    expect(service.lines[0].incomeAccountId).toBe(fixture.code("4100").id);
    const sale = await prisma.invoice.findFirstOrThrow({
      where: { memo: "Receipt OR-1001" },
      include: { lines: true },
    });
    expect(sale.lines[0].incomeAccountId).toBe(fixture.code("4000").id);
    expect(sale.lines[0].description).toBe("Two sacks of cement");
  });

  it("creates the customer once, however many rows name them", async () => {
    const staged = await stage();
    await commit(staged.batchId);

    const made = await prisma.customer.findMany({ orderBy: { name: "asc" } });
    expect(made.map((entry) => entry.name)).toEqual(["THE PICKLE FARM", "WALK-IN"]);
    expect(await prisma.invoice.count()).toBe(3);
  });

  it("leaves an unticked name behind rather than inventing a customer", async () => {
    await customer("THE PICKLE FARM");
    const staged = await stage();

    const progress = await commit(staged.batchId, { createCustomers: false });
    expect(progress.imported).toBe(1);
    expect(await prisma.customer.count()).toBe(1);
  });

  it("refuses the whole file when there is nowhere to deposit the money", async () => {
    // One answer covers the file, so finding it out on row one of four
    // hundred is no better than finding it out now.
    const staged = await stage();
    await expect(commit(staged.batchId, { depositAccountId: "" })).rejects.toThrow(
      /deposited into/i,
    );
    expect(await prisma.invoice.count()).toBe(0);
  });

  it("carries on past a row the ledger refuses, and leaves no draft behind", async () => {
    const staged = await stage();
    // July is closed; the first two rows are in it, the third is not.
    const { closeBooksThrough } = await import("@/lib/periods/close");
    await closeBooksThrough(
      { companyId: fixture.company.id, userId: owner.id, role: "OWNER" },
      new Date("2025-07-15"),
    );

    const progress = await commit(staged.batchId, { userId: owner.id });
    expect(progress.failed.length).toBeGreaterThan(0);
    expect(progress.failed[0].message).toMatch(/closed/i);
    // The rows that could post did, and the ones that could not left nothing
    // sitting in the invoice list.
    expect(await prisma.invoice.count()).toBe(progress.imported);
    expect(await prisma.invoice.count({ where: { status: "DRAFT" } })).toBe(0);
  });

  it("continues where it left off rather than importing twice", async () => {
    const staged = await stage();

    const first = await commit(staged.batchId, { limit: 2 });
    expect(first).toMatchObject({ imported: 2, done: false });
    expect(first.remaining).toBe(1);

    const second = await commit(staged.batchId);
    expect(second).toMatchObject({ imported: 1, done: true });
    expect(await prisma.invoice.count()).toBe(3);

    // And a third press changes nothing.
    await expect(commit(staged.batchId)).rejects.toThrow(/already been imported/i);
    expect(await prisma.invoice.count()).toBe(3);
  });

  it("remembers the category mapping for next month's sheet", async () => {
    const staged = await stage();
    await commit(staged.batchId);

    const other = await prisma.account.findUniqueOrThrow({
      where: { id: fixture.code("4100").id },
    });
    expect(other.importAliases).toContain("Service Income");

    // So the next upload needs no mapping at all.
    const next = await validateSalesReceiptRows({
      companyId: fixture.company.id,
      rows: (await readSalesReceiptSheet({ bytes: await workbook([ROWS[1]]), fileName: "x.xlsx" }))
        .rows,
    });
    expect(next.validCount).toBe(1);
  });

  it("warns that the same file has been imported before", async () => {
    // The same bytes, not a second workbook built from the same rows: the
    // writer stamps the file with the time it was written, so re-generating it
    // produces a different hash and this passed or failed on the clock.
    const bytes = await workbook(ROWS);
    const upload = () =>
      stageSalesReceiptImport({
        companyId: fixture.company.id,
        fileName: "sales-receipts-july.xlsx",
        bytes,
        userId: owner.id,
      });

    const first = await upload();
    await commit(first.batchId);

    const again = await upload();
    expect(again.duplicateOf).toMatchObject({ id: first.batchId, createdCount: 3 });
  });

  it("will not touch another company's batch", async () => {
    const staged = await stage();
    const elsewhere = await makeCompanyWithChart("THE PICKLE FARM");

    await expect(
      commitSalesReceiptChunk({
        companyId: elsewhere.company.id,
        batchId: staged.batchId,
        accountMap: {},
        depositAccountId: elsewhere.code("1010").id,
      }),
    ).rejects.toThrow(/not found in this company/i);
  });
});
