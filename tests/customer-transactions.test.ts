import { beforeEach, describe, expect, it } from "vitest";
import {
  customerTransactionCount,
  customerTransactions,
} from "@/lib/parties/customer-transactions";
import { buildPartyTransactionsWorkbook } from "@/lib/exports/party-transactions-workbook";
import { issueInvoice, voidInvoice } from "@/lib/invoices/service";
import { recordPayment, reversePayment } from "@/lib/invoices/payments";
import {
  makeCompanyWithChart,
  makeCustomer,
  makeDraftInvoice,
  makeUser,
  prisma,
  resetDatabase,
} from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

let fixture: Fixture;
let customer: Awaited<ReturnType<typeof makeCustomer>>;

const JULY = new Date(Date.UTC(2026, 6, 10));
const AUGUST = new Date(Date.UTC(2026, 7, 10));

beforeEach(async () => {
  await resetDatabase();
  fixture = await makeCompanyWithChart("POISE FITNESS STUDIO", "PHP");
  customer = await makeCustomer(fixture.company.id, { name: "AA PARILLA", currency: "PHP" });
});

const invoice = (rate: string, issueDate = JULY, description = "July membership") =>
  makeDraftInvoice({
    companyId: fixture.company.id,
    customerId: customer.id,
    currency: "PHP",
    issueDate,
    lines: [{ description, quantity: "1", rate, incomeAccountId: fixture.code("4000").id }],
  });

const issued = async (rate: string, issueDate = JULY, description = "July membership") => {
  const draft = await invoice(rate, issueDate, description);
  const { invoice: live } = await issueInvoice({
    companyId: fixture.company.id,
    invoiceId: draft.id,
  });
  return live;
};

const forCustomer = (period: { from?: Date; to?: Date } = {}) =>
  customerTransactions({
    companyId: fixture.company.id,
    customerId: customer.id,
    ...period,
  });

describe("a customer's own transactions (SPEC §6)", () => {
  it("brings the invoices, the sales orders and the payments into one list", async () => {
    const live = await issued("5000.00", JULY);
    await prisma.salesOrder.create({
      data: {
        companyId: fixture.company.id,
        customerId: customer.id,
        orderNumber: "SO1001",
        orderDate: AUGUST,
        currency: "PHP",
        status: "CONFIRMED",
        memo: "Ten more sessions",
        total: "9000.00",
      },
    });
    await recordPayment({
      companyId: fixture.company.id,
      customerId: customer.id,
      date: AUGUST,
      amount: "2000.00",
      currency: "PHP",
      depositAccountId: fixture.code("1000").id,
      applications: [{ invoiceId: live.id, amountApplied: "2000.00" }],
    });

    const { rows, totals } = await forCustomer();

    expect(rows.map((row) => row.kind).sort()).toEqual([
      "INVOICE",
      "PAYMENT",
      "SALES_ORDER",
    ]);
    // Newest first, the way an account is read.
    expect(rows[rows.length - 1]?.kind).toBe("INVOICE");

    expect(totals.spend.toFixed(2)).toBe("5000.00");
    expect(totals.paid.toFixed(2)).toBe("2000.00");
    expect(totals.outstanding.toFixed(2)).toBe("3000.00");

    const row = rows.find((candidate) => candidate.kind === "INVOICE");
    expect(row?.reference).toBe(live.invoiceNumber);
    expect(row?.href).toBe(`/invoices/${live.id}`);
    expect(row?.outstanding?.toFixed(2)).toBe("3000.00");
  });

  it("lists a draft invoice but counts nothing of it", async () => {
    const draft = await invoice("4000.00");

    const { rows, totals } = await forCustomer();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("Draft");
    expect(rows[0]?.reference).toBeNull();
    expect(rows[0]?.outstanding).toBeNull();
    expect(totals.spend.toFixed(2)).toBe("0.00");
    expect(totals.outstanding.toFixed(2)).toBe("0.00");

    // ...and once it is issued, it counts.
    await issueInvoice({ companyId: fixture.company.id, invoiceId: draft.id });
    const after = await forCustomer();
    expect(after.totals.spend.toFixed(2)).toBe("4000.00");
    expect(after.totals.outstanding.toFixed(2)).toBe("4000.00");
  });

  it("counts a sales order towards nothing, so a converted order is not billed twice", async () => {
    await issued("5000.00");
    await prisma.salesOrder.create({
      data: {
        companyId: fixture.company.id,
        customerId: customer.id,
        orderNumber: "SO1001",
        orderDate: JULY,
        currency: "PHP",
        status: "INVOICED",
        total: "5000.00",
      },
    });

    const { rows, totals } = await forCustomer();

    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.kind === "SALES_ORDER" && row.status === "Invoiced")).toBe(true);
    expect(totals.spend.toFixed(2)).toBe("5000.00");
    expect(totals.outstanding.toFixed(2)).toBe("5000.00");
  });

  it("drops a voided invoice and a reversed payment out of the totals, not out of the list", async () => {
    const owner = await makeUser("OWNER", fixture.company.id);
    const live = await issued("5000.00");
    const { payment } = await recordPayment({
      companyId: fixture.company.id,
      customerId: customer.id,
      date: AUGUST,
      amount: "1000.00",
      currency: "PHP",
      depositAccountId: fixture.code("1000").id,
      applications: [{ invoiceId: live.id, amountApplied: "1000.00" }],
    });

    await reversePayment({
      companyId: fixture.company.id,
      paymentId: payment.id,
      date: AUGUST,
      userId: owner.id,
    });
    await voidInvoice({
      companyId: fixture.company.id,
      invoiceId: live.id,
      date: AUGUST,
      userId: owner.id,
    });

    const { rows, totals } = await forCustomer();

    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.kind === "PAYMENT")?.status).toBe("Reversed");
    expect(rows.find((row) => row.kind === "INVOICE")?.status).toBe("Void");
    expect(totals.spend.toFixed(2)).toBe("0.00");
    expect(totals.paid.toFixed(2)).toBe("0.00");
    expect(totals.outstanding.toFixed(2)).toBe("0.00");
  });

  it("holds a foreign invoice in its own currency and totals it in base", async () => {
    const draft = await makeDraftInvoice({
      companyId: fixture.company.id,
      customerId: customer.id,
      currency: "USD",
      fxRate: "58.00",
      issueDate: JULY,
      lines: [
        { description: "Retainer", quantity: "1", rate: "100.00", incomeAccountId: fixture.code("4000").id },
      ],
    });
    await issueInvoice({ companyId: fixture.company.id, invoiceId: draft.id });

    const { rows, totals } = await forCustomer();

    expect(rows[0]?.currency).toBe("USD");
    expect(rows[0]?.amount.toFixed(2)).toBe("100.00");
    expect(rows[0]?.baseAmount.toFixed(2)).toBe("5800.00");
    expect(totals.spend.toFixed(2)).toBe("5800.00");
  });

  it("bounds the totals by the period the rows are bounded by", async () => {
    await issued("5000.00", JULY);
    await issued("3000.00", AUGUST, "August membership");

    const july = await forCustomer({ from: JULY, to: new Date(Date.UTC(2026, 6, 31)) });

    expect(july.rows).toHaveLength(1);
    expect(july.totals.spend.toFixed(2)).toBe("5000.00");
  });

  it("counts every document for the tab without reading one of them", async () => {
    await issued("5000.00");
    await invoice("1000.00", AUGUST, "Draft");
    await prisma.salesOrder.create({
      data: {
        companyId: fixture.company.id,
        customerId: customer.id,
        orderDate: AUGUST,
        currency: "PHP",
        total: "500.00",
      },
    });

    expect(await customerTransactionCount(fixture.company.id, customer.id)).toBe(3);
  });

  it("keeps another customer's documents out", async () => {
    const other = await makeCustomer(fixture.company.id, { name: "THE PICKLE FARM", currency: "PHP" });
    await issued("5000.00");

    const theirs = await customerTransactions({
      companyId: fixture.company.id,
      customerId: other.id,
    });

    expect(theirs.rows).toHaveLength(0);
    expect(theirs.totals.spend.toFixed(2)).toBe("0.00");
  });

  it("exports the same figures, under the words a customer's account uses", async () => {
    const live = await issued("5000.00");
    await recordPayment({
      companyId: fixture.company.id,
      customerId: customer.id,
      date: AUGUST,
      amount: "2000.00",
      currency: "PHP",
      depositAccountId: fixture.code("1000").id,
      applications: [{ invoiceId: live.id, amountApplied: "2000.00" }],
    });

    const { rows, totals } = await forCustomer();
    const bytes = await buildPartyTransactionsWorkbook({
      companyName: "POISE FITNESS STUDIO",
      baseCurrency: "PHP",
      party: { name: customer.name, kind: "Customer" },
      from: null,
      to: null,
      rows,
      totals,
    });

    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];

    expect(sheet?.getCell("A1").value).toBe("AA PARILLA");
    expect(sheet?.getCell("A2").value).toBe("Customer · POISE FITNESS STUDIO");
    expect(String(sheet?.getCell("A4").value)).toBe(
      "Invoiced 5000.00 · Received 2000.00 · Still owed 3000.00 (PHP)",
    );
  });
});
