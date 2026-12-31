import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { issueInvoice } from "@/lib/invoices/service";
import { recordPayment } from "@/lib/invoices/payments";
import { recordExpense } from "@/lib/payables/expenses";
import { recordBillPayment } from "@/lib/payables/bill-payments";
import { openInvoices, unpaidBills } from "@/lib/reports/unpaid";
import {
  makeCompanyWithChart,
  makeCustomer,
  makeDraftInvoice,
  makeUser,
  makeVendor,
  prisma,
  resetDatabase,
} from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

const at = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day));

/**
 * Unpaid bills and open invoices (SPEC §18).
 *
 * What these reports are *for* is working from: every document still open,
 * grouped by the party, with what is left on each. So the assertions are the
 * ones somebody paying suppliers would make — a settled document is gone, a
 * part-paid one shows both figures, the subtotals are the party's, and
 * nothing a draft or a later payment should hide is on it.
 */
describe("unpaid bills and open invoices", () => {
  let fixture: Fixture;
  let owner: Awaited<ReturnType<typeof makeUser>>;

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Unpaid Co", "PHP");
    owner = await makeUser("OWNER", fixture.company.id);
  });

  const bill = async (
    vendorId: string,
    amount: string,
    options: { date?: Date; dueDate?: Date; reference?: string } = {},
  ) => {
    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId,
      date: options.date ?? at(2026, 1, 10),
      dueDate: options.dueDate ?? at(2026, 2, 9),
      currency: "PHP",
      amount,
      expenseAccountId: fixture.code("5000").id,
      description: "Supplies",
      reference: options.reference ?? null,
      userId: owner.id,
      role: "OWNER",
    });
    return expense;
  };

  it("lists a part-paid bill with both figures, and drops one that is settled", async () => {
    const supplier = await makeVendor(fixture.company.id, "REGULAR", { name: "DAVAO LIGHT" });
    const part = await bill(supplier.id, "10000.00", { reference: "INV-77" });
    const settled = await bill(supplier.id, "4000.00", { reference: "INV-78" });

    await recordBillPayment({
      companyId: fixture.company.id,
      vendorId: supplier.id,
      date: at(2026, 2, 1),
      paymentAccountId: fixture.code("1000").id,
      currency: "PHP",
      amount: "1500.00",
      applications: [{ expenseId: part.id, amountApplied: "1500.00" }],
      userId: owner.id,
      role: "OWNER",
    });
    await recordBillPayment({
      companyId: fixture.company.id,
      vendorId: supplier.id,
      date: at(2026, 2, 1),
      paymentAccountId: fixture.code("1000").id,
      currency: "PHP",
      amount: "4000.00",
      applications: [{ expenseId: settled.id, amountApplied: "4000.00" }],
      userId: owner.id,
      role: "OWNER",
    });

    const report = await unpaidBills({
      companyId: fixture.company.id,
      asOf: at(2026, 3, 1),
      baseCurrency: "PHP",
    });

    expect(report.groups).toHaveLength(1);
    const group = report.groups[0];
    expect(group.partyName).toBe("DAVAO LIGHT");
    expect(group.documents).toHaveLength(1);

    const [document] = group.documents;
    expect(document.type).toBe("Bill");
    expect(document.number).toBe("INV-77");
    // What it was for, and what is left on it: both, because the first
    // explains the second.
    expect(document.amount.toFixed(2)).toBe("10000.00");
    expect(document.openBalance.toFixed(2)).toBe("8500.00");
    // Due 9 February, read on 1 March.
    expect(document.pastDue).toBe(20);

    expect(group.openBalance.toFixed(2)).toBe("8500.00");
    expect(report.openBalance.toFixed(2)).toBe("8500.00");
    expect(report.singleCurrency).toBe(true);
  });

  it("reads as at the date asked for, not as things stand now", async () => {
    const supplier = await makeVendor(fixture.company.id, "REGULAR", { name: "CEBU HARDWARE" });
    const owing = await bill(supplier.id, "6000.00", { reference: "SH-1" });
    await recordBillPayment({
      companyId: fixture.company.id,
      vendorId: supplier.id,
      date: at(2026, 5, 4),
      paymentAccountId: fixture.code("1000").id,
      currency: "PHP",
      amount: "6000.00",
      applications: [{ expenseId: owing.id, amountApplied: "6000.00" }],
      userId: owner.id,
      role: "OWNER",
    });

    // Paid in May, so it was still owed in March and is gone by June.
    const march = await unpaidBills({
      companyId: fixture.company.id,
      asOf: at(2026, 3, 1),
      baseCurrency: "PHP",
    });
    expect(march.openBalance.toFixed(2)).toBe("6000.00");

    const june = await unpaidBills({
      companyId: fixture.company.id,
      asOf: at(2026, 6, 1),
      baseCurrency: "PHP",
    });
    expect(june.groups).toHaveLength(0);
    expect(june.openBalance.toFixed(2)).toBe("0.00");
  });

  it("groups by payee, counts each party's documents and can be narrowed to one", async () => {
    const first = await makeVendor(fixture.company.id, "REGULAR", { name: "ALPHA SUPPLY" });
    const second = await makeVendor(fixture.company.id, "REGULAR", { name: "ZAMBO TRADING" });
    await bill(first.id, "1000.00", { reference: "A-1" });
    await bill(first.id, "2000.00", { reference: "A-2" });
    await bill(second.id, "500.00", { reference: "Z-1" });

    const all = await unpaidBills({
      companyId: fixture.company.id,
      asOf: at(2026, 3, 1),
      baseCurrency: "PHP",
    });
    // Alphabetical, so the list reads the way a list of names should.
    expect(all.groups.map((group) => group.partyName)).toEqual([
      "ALPHA SUPPLY",
      "ZAMBO TRADING",
    ]);
    expect(all.groups[0].documents).toHaveLength(2);
    expect(all.groups[0].openBalance.toFixed(2)).toBe("3000.00");
    expect(all.openBalance.toFixed(2)).toBe("3500.00");

    const narrowed = await unpaidBills({
      companyId: fixture.company.id,
      asOf: at(2026, 3, 1),
      baseCurrency: "PHP",
      vendorId: second.id,
    });
    expect(narrowed.groups).toHaveLength(1);
    expect(narrowed.openBalance.toFixed(2)).toBe("500.00");
  });

  it("shows an invoice a customer has part paid, and never a draft", async () => {
    const customer = await makeCustomer(fixture.company.id, { name: "Cebu Retail" });
    const draft = await makeDraftInvoice({
      companyId: fixture.company.id,
      customerId: customer.id,
      currency: "PHP",
      issueDate: at(2026, 1, 5),
      lines: [
        { description: "Design", quantity: "1", rate: "20000", incomeAccountId: fixture.code("4000").id },
      ],
    });
    const issued = await issueInvoice({
      companyId: fixture.company.id,
      invoiceId: draft.id,
      userId: owner.id,
      role: "OWNER",
    });
    await recordPayment({
      companyId: fixture.company.id,
      customerId: customer.id,
      date: at(2026, 1, 20),
      depositAccountId: fixture.code("1000").id,
      currency: "PHP",
      amount: "5000.00",
      applications: [{ invoiceId: draft.id, amountApplied: "5000.00" }],
      userId: owner.id,
      role: "OWNER",
    });

    // A second invoice left in draft: not owed by anybody yet, so not here.
    await makeDraftInvoice({
      companyId: fixture.company.id,
      customerId: customer.id,
      currency: "PHP",
      issueDate: at(2026, 1, 6),
      lines: [
        { description: "Later", quantity: "1", rate: "9999", incomeAccountId: fixture.code("4000").id },
      ],
    });

    const report = await openInvoices({
      companyId: fixture.company.id,
      asOf: at(2026, 3, 1),
      baseCurrency: "PHP",
    });

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].partyName).toBe("Cebu Retail");
    expect(report.groups[0].documents).toHaveLength(1);
    const [document] = report.groups[0].documents;
    expect(document.type).toBe("Invoice");
    expect(document.number).toBe(issued.invoice.invoiceNumber);
    expect(document.amount.toFixed(2)).toBe("20000.00");
    expect(document.openBalance.toFixed(2)).toBe("15000.00");
    expect(report.openBalance.toFixed(2)).toBe("15000.00");
  });

  it("totals a foreign-currency invoice in the book's own money and says so", async () => {
    const customer = await makeCustomer(fixture.company.id, { name: "Guam Imports" });
    const draft = await makeDraftInvoice({
      companyId: fixture.company.id,
      customerId: customer.id,
      currency: "USD",
      fxRate: "56.00",
      issueDate: at(2026, 1, 5),
      lines: [
        { description: "Consulting", quantity: "1", rate: "100", incomeAccountId: fixture.code("4000").id },
      ],
    });
    await issueInvoice({
      companyId: fixture.company.id,
      invoiceId: draft.id,
      userId: owner.id,
      role: "OWNER",
    });

    const report = await openInvoices({
      companyId: fixture.company.id,
      asOf: at(2026, 3, 1),
      baseCurrency: "PHP",
    });
    const [document] = report.groups[0].documents;
    // The line keeps the customer's own currency…
    expect(document.currency).toBe("USD");
    expect(document.openBalance.toFixed(2)).toBe("100.00");
    // …and the total is in the book's, at the invoice's rate.
    expect(report.openBalance.toFixed(2)).toBe("5600.00");
    expect(report.singleCurrency).toBe(false);
  });
});
