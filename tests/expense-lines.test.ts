import { beforeEach, describe, expect, it } from "vitest";
import { recordExpense, updateExpense } from "@/lib/payables/expenses";
import { expenseLinesFromForm } from "@/lib/payables/expense-lines";
import { money, sum } from "@/lib/money";
import { makeCompanyWithChart, makeUser, makeVendor, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * A bill is split across accounts by lines (SPEC §8.2).
 *
 * The invoice from the hardware store has materials on it and a delivery
 * charge. Recorded as one line it is coded wrongly on purpose; recorded as two
 * documents it is one invoice number entered twice, which is how a bill gets
 * paid twice. So the lines are the record and the header follows them.
 */

let fixture: Fixture;
let owner: Awaited<ReturnType<typeof makeUser>>;
let vendor: Awaited<ReturnType<typeof makeVendor>>;

const DATE = new Date(Date.UTC(2026, 6, 15));

beforeEach(async () => {
  await resetDatabase();
  fixture = await makeCompanyWithChart("THE PICKLE FARM");
  owner = await makeUser("OWNER", fixture.company.id);
  vendor = await makeVendor(fixture.company.id, "REGULAR", { name: "Hardware Store" });
});

const lines = (expenseId: string) =>
  prisma.expenseLine.findMany({ where: { expenseId }, orderBy: { lineNumber: "asc" } });

/**
 * The posting that stands for this expense now.
 *
 * The newest, not the un-reversed one: correcting an expense reverses the
 * original and posts again, and the reversal is itself un-reversed — so "not
 * reversed" picks up the entry that undoes the bill rather than the bill.
 */
const entryFor = (expenseId: string) =>
  prisma.journalEntry.findFirstOrThrow({
    where: { sourceType: "EXPENSE", sourceId: expenseId },
    orderBy: { entryNumber: "desc" },
    include: { lines: { orderBy: { lineNumber: "asc" } } },
  });

describe("a bill split across accounts", () => {
  it("posts a debit per line and one credit for what is owed", async () => {
    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId: vendor.id,
      date: DATE,
      currency: "PHP",
      description: "Hardware invoice",
      reference: "HW-1001",
      lines: [
        { accountId: fixture.code("6100").id, amount: "1200.00", description: "Materials" },
        { accountId: fixture.code("6300").id, amount: "300.00", description: "Delivery" },
      ],
      userId: owner.id,
      role: "OWNER",
    });

    // The header is what the lines add up to, and the account it carries is
    // the first of them — never a figure somebody typed beside the lines.
    expect(expense.amount.toFixed(2)).toBe("1500.00");
    expect(expense.balanceDue.toFixed(2)).toBe("1500.00");
    expect(expense.expenseAccountId).toBe(fixture.code("6100").id);

    const stored = await lines(expense.id);
    expect(stored.map((line) => line.lineNumber)).toEqual([1, 2]);
    expect(stored.map((line) => line.description)).toEqual(["Materials", "Delivery"]);

    const entry = await entryFor(expense.id);
    expect(entry.lines).toHaveLength(3);
    const debits = entry.lines.filter((line) => !money(line.debit).isZero());
    expect(debits.map((line) => line.accountId)).toEqual([
      fixture.code("6100").id,
      fixture.code("6300").id,
    ]);
    const payable = entry.lines.find((line) => !money(line.credit).isZero())!;
    expect(payable.accountId).toBe(fixture.system("ACCOUNTS_PAYABLE").id);
    expect(payable.credit.toFixed(2)).toBe("1500.00");
    // A/P lines carry the party, on every one of them (SPEC §4.2).
    expect(payable.vendorId).toBe(vendor.id);
  });

  it("gives a single-account expense exactly one line", async () => {
    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "DIRECT",
      date: DATE,
      currency: "PHP",
      amount: "450.00",
      expenseAccountId: fixture.code("6250").id,
      paymentAccountId: fixture.code("1000").id,
      description: "Power",
      reference: "OR-9",
      userId: owner.id,
      role: "OWNER",
    });

    const stored = await lines(expense.id);
    expect(stored).toHaveLength(1);
    expect(stored[0].accountId).toBe(fixture.code("6250").id);
    expect(stored[0].amount.toFixed(2)).toBe("450.00");
    // Nothing reading the header has to know lines exist.
    expect(expense.expenseAccountId).toBe(fixture.code("6250").id);
  });

  it("converts each line, so a foreign bill still balances to the cent", async () => {
    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId: vendor.id,
      date: DATE,
      currency: "USD",
      fxRate: "58.333333",
      description: "Imported parts",
      reference: "HW-1002",
      lines: [
        { accountId: fixture.code("6100").id, amount: "33.33" },
        { accountId: fixture.code("6300").id, amount: "16.67" },
      ],
      userId: owner.id,
      role: "OWNER",
    });

    const entry = await entryFor(expense.id);
    const debit = sum(entry.lines.map((line) => money(line.debit)));
    const credit = sum(entry.lines.map((line) => money(line.credit)));
    expect(debit.toFixed(2)).toBe(credit.toFixed(2));
    expect(expense.baseTotal.toFixed(2)).toBe(debit.toFixed(2));
    // The document's own figure stays in its own currency.
    expect(expense.amount.toFixed(2)).toBe("50.00");
  });

  it("replaces the lines when the bill is corrected", async () => {
    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId: vendor.id,
      date: DATE,
      currency: "PHP",
      description: "Hardware invoice",
      reference: "HW-1003",
      lines: [
        { accountId: fixture.code("6100").id, amount: "1200.00" },
        { accountId: fixture.code("6300").id, amount: "300.00" },
        { accountId: fixture.code("6250").id, amount: "100.00" },
      ],
      userId: owner.id,
      role: "OWNER",
    });

    await updateExpense({
      companyId: fixture.company.id,
      expenseId: expense.id,
      vendorId: vendor.id,
      date: DATE,
      currency: "PHP",
      description: "Hardware invoice",
      reference: "HW-1003",
      lines: [
        { accountId: fixture.code("6100").id, amount: "1000.00" },
        { accountId: fixture.code("1500").id, amount: "5000.00", description: "A drill" },
      ],
      userId: owner.id,
      role: "OWNER",
    });

    const stored = await lines(expense.id);
    expect(stored.map((line) => line.lineNumber)).toEqual([1, 2]);
    expect(stored.map((line) => line.amount.toFixed(2))).toEqual(["1000.00", "5000.00"]);
    const updated = await prisma.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(updated.amount.toFixed(2)).toBe("6000.00");

    // The correction's posting matches the lines it was corrected to — the
    // original is reversed, not edited.
    const entry = await entryFor(expense.id);
    const debits = entry.lines.filter((line) => !money(line.debit).isZero());
    expect(debits.map((line) => line.accountId)).toEqual([
      fixture.code("6100").id,
      fixture.code("1500").id,
    ]);
    expect(sum(debits.map((line) => money(line.debit))).toFixed(2)).toBe("6000.00");
  });

  it("refuses a line worth nothing, and writes none of it", async () => {
    await expect(
      recordExpense({
        companyId: fixture.company.id,
        kind: "BILL",
        vendorId: vendor.id,
        date: DATE,
        currency: "PHP",
        description: "Hardware invoice",
        reference: "HW-1004",
        lines: [
          { accountId: fixture.code("6100").id, amount: "1200.00" },
          { accountId: fixture.code("6300").id, amount: "0" },
        ],
        userId: owner.id,
        role: "OWNER",
      }),
    ).rejects.toThrow(/Line 2 must be more than zero/i);

    expect(await prisma.expense.count({ where: { companyId: fixture.company.id } })).toBe(0);
    expect(await prisma.expenseLine.count()).toBe(0);
  });

  it("refuses a line coded to another company's account", async () => {
    const other = await makeCompanyWithChart("KASAGAMI APARTMENTS");

    await expect(
      recordExpense({
        companyId: fixture.company.id,
        kind: "BILL",
        vendorId: vendor.id,
        date: DATE,
        currency: "PHP",
        description: "Hardware invoice",
        reference: "HW-1005",
        lines: [
          { accountId: fixture.code("6100").id, amount: "1200.00" },
          { accountId: other.code("6300").id, amount: "300.00" },
        ],
        userId: owner.id,
        role: "OWNER",
      }),
    ).rejects.toThrow(/not in this company/i);

    expect(await prisma.expense.count({ where: { companyId: fixture.company.id } })).toBe(0);
  });
});

describe("the lines as the form submits them", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.append(key, value);
    return data;
  };

  it("reads the rows in order, with what a person actually types", () => {
    const read = expenseLinesFromForm(
      form({
        "line-0-description": " Materials ",
        "line-0-accountId": "acc-1",
        "line-0-amount": " 1,200.00 ",
        "line-1-description": "",
        "line-1-accountId": "acc-2",
        "line-1-amount": "300",
      }),
    );

    expect(read).toHaveLength(2);
    expect(read[0].description).toBe("Materials");
    expect(money(read[0].amount).toFixed(2)).toBe("1200.00");
    expect(read[1].description).toBeNull();
    expect(money(read[1].amount).toFixed(2)).toBe("300.00");
  });

  it("skips a row somebody added and left empty", () => {
    const read = expenseLinesFromForm(
      form({
        "line-0-accountId": "acc-1",
        "line-0-amount": "100",
        "line-1-accountId": "",
        "line-1-amount": "",
        "line-2-accountId": "acc-2",
        "line-2-amount": "50",
      }),
    );

    expect(read.map((line) => line.accountId)).toEqual(["acc-1", "acc-2"]);
  });

  it("is nothing at all when the form carries no lines", () => {
    expect(expenseLinesFromForm(form({ description: "Just a description" }))).toEqual([]);
  });
});
