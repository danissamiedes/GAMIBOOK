import { beforeEach, describe, expect, it } from "vitest";
import { createClass, updateClass, classUsage, classLabel } from "@/lib/classes/classes";
import { postJournalEntry, reverseJournalEntry } from "@/lib/ledger/post";
import { recordExpense, updateExpense } from "@/lib/payables/expenses";
import { recordSalesReceipt } from "@/lib/sales-receipts/record";
import { generateOccurrence } from "@/lib/invoices/recurring";
import { generateBillOccurrence } from "@/lib/payables/recurring-bills";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { profitAndLossByClass } from "@/lib/reports/profit-loss-by-class";
import { PostingError } from "@/lib/errors";
import {
  makeCompanyWithChart,
  makeCustomer,
  makeUser,
  makeVendor,
  prisma,
  resetDatabase,
} from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * Classes, and the Profit & Loss built on them (SPEC §12.1 extension).
 *
 * The one invariant everything here is really testing: **the class columns and
 * the Unclassified column add up to the ordinary P&L**. A report that can
 * disagree with the statement it is a cut of is worse than no report, so most
 * of these assert the tie-out as well as the figure.
 */

let fixture: Fixture;
let owner: Awaited<ReturnType<typeof makeUser>>;

const JUNE = new Date("2026-06-10T00:00:00.000Z");
const JULY = new Date("2026-07-10T00:00:00.000Z");
const FROM = new Date("2026-01-01T00:00:00.000Z");
const TO = new Date("2026-12-31T00:00:00.000Z");

beforeEach(async () => {
  await resetDatabase();
  fixture = await makeCompanyWithChart("KASAGAMI APARTMENTS");
  owner = await makeUser("OWNER", fixture.company.id);
});

const cebu = () => createClass({ companyId: fixture.company.id, name: "Cebu branch", code: "CEB" });
const manila = () =>
  createClass({ companyId: fixture.company.id, name: "Manila branch", code: "MNL" });

const report = () =>
  profitAndLossByClass({ companyId: fixture.company.id, from: FROM, to: TO });

const plain = () => profitAndLoss({ companyId: fixture.company.id, from: FROM, to: TO });

describe("keeping a list of classes", () => {
  it("names one, with or without a code", async () => {
    const withCode = await cebu();
    expect(classLabel(withCode)).toBe("CEB — Cebu branch");

    const bare = await createClass({ companyId: fixture.company.id, name: "Head office" });
    expect(bare.code).toBeNull();
    expect(classLabel(bare)).toBe("Head office");
  });

  it("will not take the same name twice in one book", async () => {
    await cebu();
    await expect(cebu()).rejects.toThrow(/already has a class/);
  });

  it("lets two books each have a Cebu branch", async () => {
    await cebu();
    const other = await makeCompanyWithChart("THE PICKLE FARM");
    const theirs = await createClass({ companyId: other.company.id, name: "Cebu branch" });
    expect(theirs.id).toBeTruthy();
  });

  it("refuses a blank name", async () => {
    await expect(
      createClass({ companyId: fixture.company.id, name: "   " }),
    ).rejects.toThrow(/needs a name/);
  });

  it("retires one without touching what is coded to it", async () => {
    const branch = await cebu();
    await postJournalEntry({
      companyId: fixture.company.id,
      date: JUNE,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "500.00", classId: branch.id },
        { accountId: fixture.code("1000").id, credit: "500.00" },
      ],
    });

    await updateClass({
      companyId: fixture.company.id,
      classId: branch.id,
      name: "Cebu branch",
      code: "CEB",
      isActive: false,
    });

    const usage = await classUsage(fixture.company.id, branch.id);
    expect(usage.journalLines).toBe(1);

    // Still a column, because the lines still carry it.
    const built = await report();
    expect(built.columns.map((column) => column.label)).toEqual(["CEB — Cebu branch"]);
  });
});

describe("a class on a posted line", () => {
  it("refuses a class from another company", async () => {
    const other = await makeCompanyWithChart("THE PICKLE FARM");
    const theirs = await createClass({ companyId: other.company.id, name: "Theirs" });

    await expect(
      postJournalEntry({
        companyId: fixture.company.id,
        date: JUNE,
        sourceType: "MANUAL",
        role: "OWNER",
        lines: [
          { accountId: fixture.code("6000").id, debit: "100.00", classId: theirs.id },
          { accountId: fixture.code("1000").id, credit: "100.00" },
        ],
      }),
    ).rejects.toThrow(/class does not exist in this company/);
  });

  it("is optional: an entry with no class posts exactly as before", async () => {
    const entry = await postJournalEntry({
      companyId: fixture.company.id,
      date: JUNE,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "100.00" },
        { accountId: fixture.code("1000").id, credit: "100.00" },
      ],
    });
    expect(entry.lines.every((line) => line.classId === null)).toBe(true);
  });

  it("carries the class into a reversal, so the column nets to nothing", async () => {
    const branch = await cebu();
    const entry = await postJournalEntry({
      companyId: fixture.company.id,
      date: JUNE,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "400.00", classId: branch.id },
        { accountId: fixture.code("1000").id, credit: "400.00" },
      ],
    });

    const reversal = await reverseJournalEntry({
      companyId: fixture.company.id,
      entryId: entry.id,
      date: JULY,
      role: "OWNER",
    });
    const reversed = reversal.lines.find((line) => !money0(line.credit));
    expect(reversed?.classId).toBe(branch.id);

    const built = await report();
    // One column, and it comes to nothing: the charge and its undoing.
    expect(built.columns).toHaveLength(1);
    expect(built.expenses.columns[0].toFixed(2)).toBe("0.00");
  });
});

const money0 = (value: { toString(): string }) => Number(value.toString()) === 0;

describe("the report's columns", () => {
  it("says so when the book has no classes at all", async () => {
    const built = await report();
    expect(built.noClasses).toBe(true);
    expect(built.columns).toEqual([]);
  });

  it("leaves out a class with nothing in the period", async () => {
    const branch = await cebu();
    await manila();
    await postJournalEntry({
      companyId: fixture.company.id,
      date: JUNE,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "100.00", classId: branch.id },
        { accountId: fixture.code("1000").id, credit: "100.00" },
      ],
    });

    const built = await report();
    expect(built.noClasses).toBe(false);
    expect(built.columns.map((column) => column.label)).toEqual(["CEB — Cebu branch"]);
  });

  it("puts Unclassified last, and only when something is", async () => {
    const branch = await cebu();
    await postJournalEntry({
      companyId: fixture.company.id,
      date: JUNE,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "100.00", classId: branch.id },
        { accountId: fixture.code("1000").id, credit: "100.00" },
      ],
    });

    let built = await report();
    expect(built.columns.map((column) => column.classId)).toEqual([branch.id]);

    await postJournalEntry({
      companyId: fixture.company.id,
      date: JULY,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "60.00" },
        { accountId: fixture.code("1000").id, credit: "60.00" },
      ],
    });

    built = await report();
    expect(built.columns.map((column) => column.classId)).toEqual([branch.id, null]);
    expect(built.columns[1].label).toBe("Unclassified");
  });
});

describe("the figures", () => {
  it("splits a cost between two branches and ties to the P&L", async () => {
    const ceb = await cebu();
    const mnl = await manila();

    const post = (classId: string | null, amount: string) =>
      postJournalEntry({
        companyId: fixture.company.id,
        date: JUNE,
        sourceType: "MANUAL",
        role: "OWNER",
        lines: [
          { accountId: fixture.code("6000").id, debit: amount, classId },
          { accountId: fixture.code("1000").id, credit: amount },
        ],
      });

    await post(ceb.id, "1000.00");
    await post(mnl.id, "600.00");
    await post(null, "150.00");

    const built = await report();
    expect(built.columns.map((column) => column.label)).toEqual([
      "CEB — Cebu branch",
      "MNL — Manila branch",
      "Unclassified",
    ]);
    expect(built.expenses.columns.map((amount) => amount.toFixed(2))).toEqual([
      "1000.00",
      "600.00",
      "150.00",
    ]);
    expect(built.expenses.total.toFixed(2)).toBe("1750.00");

    // The whole point: the Total column is the ordinary statement.
    const statement = await plain();
    expect(built.expenses.total.toFixed(2)).toBe(statement.expenses.toFixed(2));
    expect(built.netIncome.total.toFixed(2)).toBe(statement.netIncome.toFixed(2));
  });

  it("states income on its own side, class by class", async () => {
    const ceb = await cebu();
    await postJournalEntry({
      companyId: fixture.company.id,
      date: JUNE,
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("1000").id, debit: "900.00" },
        { accountId: fixture.code("4000").id, credit: "900.00", classId: ceb.id },
      ],
    });

    const built = await report();
    expect(built.income.columns[0].toFixed(2)).toBe("900.00");
    expect(built.netIncome.columns[0].toFixed(2)).toBe("900.00");
  });

  it("keeps a class out of the period it does not belong to", async () => {
    const ceb = await cebu();
    await postJournalEntry({
      companyId: fixture.company.id,
      date: new Date("2025-06-10T00:00:00.000Z"),
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6000").id, debit: "999.00", classId: ceb.id },
        { accountId: fixture.code("1000").id, credit: "999.00" },
      ],
    });

    const built = await report();
    expect(built.columns).toEqual([]);
    expect(built.noClasses).toBe(false);
  });
});

describe("documents carry it to the ledger", () => {
  it("a direct expense puts its class on the debit and not on the cash", async () => {
    const ceb = await cebu();
    const vendor = await makeVendor(fixture.company.id);

    const { entry } = await recordExpense({
      companyId: fixture.company.id,
      kind: "DIRECT",
      vendorId: vendor.id,
      date: JUNE,
      currency: "PHP",
      paymentAccountId: fixture.code("1000").id,
      description: "Repairs in Cebu",
      reference: "OR-5001",
      lines: [{ accountId: fixture.code("6000").id, amount: "750.00", classId: ceb.id }],
      userId: owner.id,
      role: "OWNER",
    });

    const debit = entry.lines.find((line) => line.accountId === fixture.code("6000").id);
    const credit = entry.lines.find((line) => line.accountId === fixture.code("1000").id);
    expect(debit?.classId).toBe(ceb.id);
    // The money left a bank account; a bank account is not a branch.
    expect(credit?.classId).toBeNull();

    const built = await report();
    expect(built.expenses.columns[0].toFixed(2)).toBe("750.00");
  });

  it("a bill split across two classes posts two debits, one each", async () => {
    const ceb = await cebu();
    const mnl = await manila();
    const vendor = await makeVendor(fixture.company.id);

    const { entry } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId: vendor.id,
      date: JUNE,
      currency: "PHP",
      description: "Shared electricity",
      reference: "MERALCO-9912",
      lines: [
        { accountId: fixture.code("6000").id, amount: "300.00", classId: ceb.id },
        { accountId: fixture.code("6000").id, amount: "200.00", classId: mnl.id },
      ],
      userId: owner.id,
      role: "OWNER",
    });

    const debits = entry.lines.filter((line) => !money0(line.debit));
    expect(debits.map((line) => line.classId).sort()).toEqual([ceb.id, mnl.id].sort());

    const built = await report();
    expect(built.expenses.columns.map((amount) => amount.toFixed(2))).toEqual([
      "300.00",
      "200.00",
    ]);
  });

  it("refuses a bill coded to another company's class, writing nothing", async () => {
    const other = await makeCompanyWithChart("THE PICKLE FARM");
    const theirs = await createClass({ companyId: other.company.id, name: "Theirs" });
    const vendor = await makeVendor(fixture.company.id);

    await expect(
      recordExpense({
        companyId: fixture.company.id,
        kind: "BILL",
        vendorId: vendor.id,
        date: JUNE,
        currency: "PHP",
        description: "Nope",
        reference: "X-1",
        lines: [{ accountId: fixture.code("6000").id, amount: "100.00", classId: theirs.id }],
        userId: owner.id,
        role: "OWNER",
      }),
    ).rejects.toThrow(PostingError);

    expect(await prisma.expense.count({ where: { companyId: fixture.company.id } })).toBe(0);
  });

  it("a correction moves the cost from one class to another", async () => {
    const ceb = await cebu();
    const mnl = await manila();
    const vendor = await makeVendor(fixture.company.id);

    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId: vendor.id,
      date: JUNE,
      currency: "PHP",
      description: "Coded to the wrong branch",
      reference: "INV-7788",
      lines: [{ accountId: fixture.code("6000").id, amount: "500.00", classId: ceb.id }],
      userId: owner.id,
      role: "OWNER",
    });

    await updateExpense({
      companyId: fixture.company.id,
      expenseId: expense.id,
      vendorId: vendor.id,
      date: JUNE,
      currency: "PHP",
      description: "Coded to the wrong branch",
      reference: "INV-7788",
      lines: [{ accountId: fixture.code("6000").id, amount: "500.00", classId: mnl.id }],
      userId: owner.id,
      role: "OWNER",
    });

    const built = await report();
    const index = (label: string) => built.columns.findIndex((column) => column.label === label);
    // The original and its reversal cancel in Cebu; the repost lands in Manila.
    expect(built.expenses.columns[index("CEB — Cebu branch")].toFixed(2)).toBe("0.00");
    expect(built.expenses.columns[index("MNL — Manila branch")].toFixed(2)).toBe("500.00");
    expect(built.expenses.total.toFixed(2)).toBe("500.00");
  });

  it("a sales receipt carries its class to the income line", async () => {
    const ceb = await cebu();
    const customer = await makeCustomer(fixture.company.id, { name: "WALK-IN" });

    const { invoiceId } = await recordSalesReceipt({
      companyId: fixture.company.id,
      customerId: customer.id,
      date: JUNE,
      currency: "PHP",
      lines: [
        {
          description: "A night in 2B",
          amount: "2500.00",
          incomeAccountId: fixture.code("4000").id,
          classId: ceb.id,
        },
      ],
      depositAccountId: fixture.code("1000").id,
      method: "CASH",
      reference: "OR-2001",
      userId: owner.id,
      role: "OWNER",
    });

    const lines = await prisma.invoiceLine.findMany({ where: { invoiceId } });
    expect(lines[0].classId).toBe(ceb.id);

    const built = await report();
    expect(built.income.columns[0].toFixed(2)).toBe("2500.00");
    // And the receivable and the cash that settled it carry no class.
    const statement = await plain();
    expect(built.income.total.toFixed(2)).toBe(statement.income.toFixed(2));
  });
});

describe("a recurring template carries it to what it writes", () => {
  it("copies the invoice template's class onto the invoice it generates", async () => {
    const ceb = await cebu();
    const customer = await makeCustomer(fixture.company.id, { name: "RETAINER CLIENT" });

    const template = await prisma.recurringInvoiceTemplate.create({
      data: {
        companyId: fixture.company.id,
        customerId: customer.id,
        name: "Monthly retainer",
        frequency: "MONTHLY",
        dayOfMonth: 1,
        startDate: JUNE,
        nextRunDate: JUNE,
        currency: "PHP",
        paymentTermsDays: 30,
        // AUTO_SEND so it issues and posts; a draft reaches no ledger and
        // therefore no report.
        mode: "AUTO_SEND",
        lines: {
          create: [
            {
              lineNumber: 1,
              description: "Retainer",
              quantity: "1",
              rate: "25000.00",
              incomeAccountId: fixture.code("4000").id,
              classId: ceb.id,
            },
          ],
        },
      },
    });

    const result = await generateOccurrence({ templateId: template.id, scheduledDate: JUNE });
    expect(result.status).toBe("ISSUED");

    const lines = await prisma.invoiceLine.findMany({
      where: { invoiceId: result.invoiceId! },
    });
    expect(lines[0].classId).toBe(ceb.id);

    const built = await report();
    expect(built.columns.map((column) => column.label)).toEqual(["CEB — Cebu branch"]);
    expect(built.income.columns[0].toFixed(2)).toBe("25000.00");
    // And nothing is left over in Unclassified: a generated invoice is as
    // classified as a typed one.
    const statement = await plain();
    expect(built.income.total.toFixed(2)).toBe(statement.income.toFixed(2));
  });

  it("copies the bill template's class onto the bill it records", async () => {
    const mnl = await manila();
    const vendor = await makeVendor(fixture.company.id);

    const template = await prisma.recurringBillTemplate.create({
      data: {
        companyId: fixture.company.id,
        vendorId: vendor.id,
        name: "Office rent",
        kind: "BILL",
        frequency: "MONTHLY",
        dayOfMonth: 1,
        startDate: JUNE,
        nextRunDate: JUNE,
        currency: "PHP",
        amount: "18000.00",
        expenseAccountId: fixture.code("6000").id,
        paymentTermsDays: 15,
        description: "Office rent",
        reference: "RENT-JUNE",
        classId: mnl.id,
      },
    });

    const result = await generateBillOccurrence({ templateId: template.id, scheduledDate: JUNE });
    expect(result.status).toBe("RECORDED");

    const expense = await prisma.expense.findFirstOrThrow({
      where: { companyId: fixture.company.id },
      include: { lines: true },
    });
    expect(expense.lines[0].classId).toBe(mnl.id);

    const built = await report();
    expect(built.columns.map((column) => column.label)).toEqual(["MNL — Manila branch"]);
    expect(built.expenses.columns[0].toFixed(2)).toBe("18000.00");
  });

  it("leaves a template with no class exactly where it was", async () => {
    await cebu();
    const vendor = await makeVendor(fixture.company.id);

    const template = await prisma.recurringBillTemplate.create({
      data: {
        companyId: fixture.company.id,
        vendorId: vendor.id,
        name: "Internet",
        kind: "BILL",
        frequency: "MONTHLY",
        dayOfMonth: 1,
        startDate: JUNE,
        nextRunDate: JUNE,
        currency: "PHP",
        amount: "2500.00",
        expenseAccountId: fixture.code("6000").id,
        paymentTermsDays: 15,
        description: "Internet",
        reference: "PLDT-JUNE",
      },
    });

    const result = await generateBillOccurrence({ templateId: template.id, scheduledDate: JUNE });
    expect(result.status).toBe("RECORDED");

    const built = await report();
    // Cebu has nothing in the period, so it earns no column; the cost is
    // Unclassified, counted rather than dropped.
    expect(built.columns.map((column) => column.classId)).toEqual([null]);
    expect(built.expenses.columns[0].toFixed(2)).toBe("2500.00");
  });
});
