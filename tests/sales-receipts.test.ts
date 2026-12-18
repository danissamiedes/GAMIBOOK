import { beforeEach, describe, expect, it } from "vitest";
import { recordSalesReceipt, SalesReceiptError } from "@/lib/sales-receipts/record";
import { arAging } from "@/lib/invoices/aging";
import { salesByCustomer } from "@/lib/reports/sales-by-customer";
import { trialBalance } from "@/lib/ledger/reports";
import { makeCompanyWithChart, makeUser, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * One sales receipt, recorded by hand (SPEC §8.3).
 *
 * The same posting the spreadsheet import performs row by row, which is the
 * point of these: a receipt typed into the form and one imported from a sheet
 * must leave identical records behind. What is asserted here is what a receipt
 * is for — a numbered document, paid in full on the day of the sale, that never
 * sits in receivables and does appear in Sales by customer.
 */

let fixture: Fixture;
let owner: Awaited<ReturnType<typeof makeUser>>;
let customerId: string;

const JULY = new Date("2025-07-05T00:00:00.000Z");

beforeEach(async () => {
  await resetDatabase();
  fixture = await makeCompanyWithChart("BOOKKEEPING POINT");
  owner = await makeUser("OWNER", fixture.company.id);
  const customer = await prisma.customer.create({
    data: {
      companyId: fixture.company.id,
      name: "WALK-IN",
      emails: [],
      defaultCurrency: "PHP",
    },
  });
  customerId = customer.id;
});

const receipt = (overrides: Partial<Parameters<typeof recordSalesReceipt>[0]> = {}) =>
  recordSalesReceipt({
    companyId: fixture.company.id,
    customerId,
    date: JULY,
    amount: "1200.00",
    currency: "PHP",
    description: "Two sacks of cement",
    incomeAccountId: fixture.code("4000").id,
    depositAccountId: fixture.code("1000").id,
    method: "CASH",
    reference: "OR-1001",
    userId: owner.id,
    role: "OWNER",
    ...overrides,
  });

describe("recording a sales receipt", () => {
  it("issues a numbered invoice and settles it the same day", async () => {
    const { invoiceId, paymentId } = await receipt();

    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(invoice.invoiceNumber).toBe("INV1001");
    expect(invoice.status).toBe("PAID");
    expect(invoice.balanceDue.toFixed(2)).toBe("0.00");
    expect(invoice.total.toFixed(2)).toBe("1200.00");
    // Nothing ever falls due, so the due date is the day of the sale.
    expect(invoice.dueDate.getTime()).toBe(invoice.issueDate.getTime());
    expect(invoice.memo).toBe("Receipt OR-1001");

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.amount.toFixed(2)).toBe("1200.00");
    expect(payment.method).toBe("CASH");
    expect(payment.reference).toBe("OR-1001");
    expect(payment.depositAccountId).toBe(fixture.code("1000").id);
  });

  it("leaves nothing in receivables and the books balanced", async () => {
    await receipt();

    const aging = await arAging({
      companyId: fixture.company.id,
      asOf: new Date("2025-12-31"),
    });
    expect(aging.totals.total.toFixed(2)).toBe("0.00");

    const tb = await trialBalance({
      companyId: fixture.company.id,
      asOf: new Date("2025-12-31"),
    });
    expect(tb.totalDebit.toFixed(2)).toBe(tb.totalCredit.toFixed(2));
    const bank = tb.rows.find((row) => row.code === "1000");
    expect(bank?.debit.toFixed(2)).toBe("1200.00");
  });

  it("puts the sale where Sales by customer can see it", async () => {
    // The whole reason a receipt is an invoice rather than a journal entry:
    // that report reads invoices, not the ledger.
    await receipt();

    const report = await salesByCustomer({
      companyId: fixture.company.id,
      from: new Date("2025-07-01"),
      to: new Date("2025-07-31"),
    });
    const walkIn = report.rows.find((row) => row.customerName === "WALK-IN");
    expect(walkIn?.invoiceCount).toBe(1);
    expect(walkIn?.invoiced.toFixed(2)).toBe("1200.00");
    expect(walkIn?.outstanding.toFixed(2)).toBe("0.00");
  });

  it("says plainly when the sale posted but the payment did not", async () => {
    // A deposit account that is not this company's: the invoice is issued by
    // then, so it stands as a posted document and the caller is told it is
    // sitting unpaid rather than left to discover it in the invoice list.
    const other = await makeCompanyWithChart("THE PICKLE FARM");

    await expect(receipt({ depositAccountId: other.code("1000").id })).rejects.toThrow(
      /sitting unpaid/,
    );

    const invoices = await prisma.invoice.findMany({
      where: { companyId: fixture.company.id },
    });
    expect(invoices).toHaveLength(1);
    expect(invoices[0].status).toBe("ISSUED");
    expect(invoices[0].balanceDue.toFixed(2)).toBe("1200.00");
    expect(await prisma.payment.count({ where: { companyId: fixture.company.id } })).toBe(0);
  });

  it("carries the stranded invoice on the error so the caller can name it", async () => {
    const other = await makeCompanyWithChart("THE PICKLE FARM");

    const thrown = await receipt({ depositAccountId: other.code("1000").id }).catch(
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(SalesReceiptError);
    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { companyId: fixture.company.id },
    });
    expect((thrown as SalesReceiptError).strandedInvoiceId).toBe(invoice.id);
  });

  it("clears away the draft when nothing posted at all", async () => {
    // Zero cannot be issued, and the draft that was written on the way there
    // is nobody's record, so it goes rather than sitting in the invoice list
    // looking like unfinished work.
    await expect(receipt({ amount: "0.00" })).rejects.toThrow();

    expect(await prisma.invoice.count({ where: { companyId: fixture.company.id } })).toBe(0);
    expect(await prisma.payment.count({ where: { companyId: fixture.company.id } })).toBe(0);
  });

  it("refuses a customer from another company before writing anything", async () => {
    const other = await makeCompanyWithChart("THE PICKLE FARM");
    const stranger = await prisma.customer.create({
      data: {
        companyId: other.company.id,
        name: "SOMEBODY ELSE",
        emails: [],
        defaultCurrency: "PHP",
      },
    });

    await expect(receipt({ customerId: stranger.id })).rejects.toThrow(
      /Customer not found in this company/,
    );
    expect(await prisma.invoice.count()).toBe(0);
  });

  it("refuses a currency the rate of 1 would be a lie about", async () => {
    // The receipt posts at a rate of 1 by construction. A sale in another
    // currency is an invoice and a payment, where the day's rate is stated.
    await expect(receipt({ currency: "USD" })).rejects.toThrow(/recorded in PHP/);
    expect(await prisma.invoice.count()).toBe(0);
  });

  it("calls it a sales receipt when there is no receipt number", async () => {
    const { invoiceId } = await receipt({ reference: null });
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(invoice.memo).toBe("Sales receipt");
    const payment = await prisma.payment.findFirstOrThrow({
      where: { companyId: fixture.company.id },
    });
    expect(payment.reference).toBeNull();
  });
});

/**
 * A receipt for more than one thing (SPEC §8.3).
 *
 * A day's takings is classes and merchandise, and a counter sale is often a
 * service plus the part fitted. One receipt, a line each, and the money that
 * came in is their sum — the same shape the bill form uses, because it is the
 * same problem seen from the other side.
 */
describe("a receipt split across lines", () => {
  it("puts each line on its own account and settles the lot", async () => {
    const { invoiceId, paymentId } = await recordSalesReceipt({
      companyId: fixture.company.id,
      customerId,
      date: JULY,
      currency: "PHP",
      lines: [
        { description: "Monthly class", amount: "2500.00", incomeAccountId: fixture.code("4000").id },
        { description: "Water bottle", amount: "350.00", incomeAccountId: fixture.code("4100").id },
      ],
      depositAccountId: fixture.code("1010").id,
      method: "CASH",
      reference: "OR-2001",
      userId: owner.id,
      role: "OWNER",
    });

    const invoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      include: { lines: { orderBy: { lineNumber: "asc" } } },
    });
    expect(invoice.total.toFixed(2)).toBe("2850.00");
    expect(invoice.status).toBe("PAID");
    expect(invoice.lines.map((line) => line.description)).toEqual([
      "Monthly class",
      "Water bottle",
    ]);
    expect(invoice.lines.map((line) => line.incomeAccountId)).toEqual([
      fixture.code("4000").id,
      fixture.code("4100").id,
    ]);

    // The payment is the whole receipt, not the first line.
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.amount.toFixed(2)).toBe("2850.00");

    // And both income accounts carry their own share.
    const entry = await prisma.journalEntry.findFirstOrThrow({
      where: { companyId: fixture.company.id, sourceType: "INVOICE", sourceId: invoiceId },
      include: { lines: { orderBy: { lineNumber: "asc" } } },
    });
    const credits = entry.lines.filter((line) => !line.credit.isZero());
    expect(credits.map((line) => line.credit.toFixed(2)).sort()).toEqual(["2500.00", "350.00"]);
  });

  it("credits a liability when the line is a deposit taken, not a sale", async () => {
    // The whole chart is on offer, and this is why: money taken now that is
    // not yet earned is owed back, not income.
    const { invoiceId } = await recordSalesReceipt({
      companyId: fixture.company.id,
      customerId,
      date: JULY,
      currency: "PHP",
      lines: [
        { description: "First month", amount: "2500.00", incomeAccountId: fixture.code("4000").id },
        { description: "Locker deposit", amount: "500.00", incomeAccountId: fixture.code("2300").id },
      ],
      depositAccountId: fixture.code("1000").id,
      userId: owner.id,
      role: "OWNER",
      reference: "OR-2002",
    });

    const balances = await trialBalance({ companyId: fixture.company.id, asOf: JULY });
    const accrued = balances.rows.find((row) => row.code === "2300");
    expect(accrued?.credit.toFixed(2)).toBe("500.00");
    expect(invoiceId).toBeTruthy();
  });

  it("refuses a line worth nothing, or one with nothing on it, before writing anything", async () => {
    await expect(
      recordSalesReceipt({
        companyId: fixture.company.id,
        customerId,
        date: JULY,
        currency: "PHP",
        lines: [
          { description: "Monthly class", amount: "2500.00", incomeAccountId: fixture.code("4000").id },
          { description: "Water bottle", amount: "0", incomeAccountId: fixture.code("4100").id },
        ],
        depositAccountId: fixture.code("1000").id,
        userId: owner.id,
        role: "OWNER",
        reference: "OR-2003",
      }),
    ).rejects.toThrow(/Line 2 must be more than zero/i);

    await expect(
      recordSalesReceipt({
        companyId: fixture.company.id,
        customerId,
        date: JULY,
        currency: "PHP",
        lines: [
          { description: "Monthly class", amount: "2500.00", incomeAccountId: fixture.code("4000").id },
          { description: "  ", amount: "350.00", incomeAccountId: fixture.code("4100").id },
        ],
        depositAccountId: fixture.code("1000").id,
        userId: owner.id,
        role: "OWNER",
        reference: "OR-2004",
      }),
    ).rejects.toThrow(/Line 2 needs a description/i);

    // Nothing half-made: no draft invoice, no payment.
    expect(await prisma.invoice.count({ where: { companyId: fixture.company.id } })).toBe(0);
  });

  it("refuses a line coded to another company's account, before writing anything", async () => {
    const other = await makeCompanyWithChart("THE PICKLE FARM");

    await expect(
      recordSalesReceipt({
        companyId: fixture.company.id,
        customerId,
        date: JULY,
        currency: "PHP",
        lines: [
          { description: "Monthly class", amount: "2500.00", incomeAccountId: fixture.code("4000").id },
          { description: "Jars", amount: "350.00", incomeAccountId: other.code("4000").id },
        ],
        depositAccountId: fixture.code("1000").id,
        userId: owner.id,
        role: "OWNER",
        reference: "OR-2005",
      }),
    ).rejects.toThrow(/not in this company/i);

    expect(await prisma.invoice.count({ where: { companyId: fixture.company.id } })).toBe(0);
  });
});

describe("telling a receipt from an invoice", () => {
  it("marks the invoice a receipt made, and leaves an ordinary invoice alone", async () => {
    const { invoiceId } = await receipt();

    const made = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(made.isSalesReceipt).toBe(true);
    // The terms text is still written, because it is what the document says
    // to the customer. It is simply no longer what the list reads.
    expect(made.terms).toBe("Paid on receipt");

    const ordinary = await prisma.invoice.create({
      data: {
        companyId: fixture.company.id,
        customerId,
        issueDate: JULY,
        dueDate: JULY,
        currency: "PHP",
        terms: "Paid on receipt",
      },
    });
    // Even with the same terms typed onto it: the flag is set by the act of
    // recording a receipt, not by what the terms happen to say.
    expect(ordinary.isSalesReceipt).toBe(false);

    const listed = await prisma.invoice.findMany({
      where: { companyId: fixture.company.id, isSalesReceipt: true },
      select: { id: true },
    });
    expect(listed.map((row) => row.id)).toEqual([invoiceId]);
  });
});
