import { beforeEach, describe, expect, it } from "vitest";
import { codingAccounts, firstCodingAccount } from "@/lib/ledger/coding-accounts";
import { recordExpense } from "@/lib/payables/expenses";
import { balancesByAccount } from "@/lib/reports/balances";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { makeCompanyWithChart, makeUser, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * What an expense or a bill may be coded to (SPEC §8.2).
 *
 * Half of what a business pays for is not an expense: equipment is an asset,
 * a loan repayment settles a liability, an owner taking money out is equity.
 * The picker offers the whole chart and holds back only the two control
 * accounts whose balances have to come from documents.
 */

let fixture: Fixture;
let owner: Awaited<ReturnType<typeof makeUser>>;

beforeEach(async () => {
  await resetDatabase();
  fixture = await makeCompanyWithChart("POISE FITNESS STUDIO");
  owner = await makeUser("OWNER", fixture.company.id);
});

const labels = (groups: Awaited<ReturnType<typeof codingAccounts>>) =>
  groups.map((group) => group.label);

const ids = (groups: Awaited<ReturnType<typeof codingAccounts>>) =>
  groups.flatMap((group) => group.accounts.map((account) => account.id));

describe("the accounts an expense can be coded to", () => {
  it("offers the whole chart, expenses first", async () => {
    const groups = await codingAccounts(fixture.company.id);

    expect(labels(groups)).toEqual(["Expenses", "Assets", "Liabilities", "Equity", "Income"]);
    // The default the form lands on is still an expense account, not the bank.
    const first = groups[0].accounts[0];
    expect(firstCodingAccount(groups)).toBe(first.id);
    expect(first.code.startsWith("5")).toBe(true);
  });

  it("includes the asset, liability and equity accounts an expense may land in", async () => {
    const groups = await codingAccounts(fixture.company.id);
    const offered = ids(groups);

    // Equipment, the case that started this: a purchase that belongs on the
    // balance sheet rather than in the profit and loss.
    expect(offered).toContain(fixture.code("1500").id);
    const assets = groups.find((group) => group.label === "Assets");
    expect(assets!.accounts.some((account) => account.code === "1000")).toBe(true);
    expect(groups.find((group) => group.label === "Liabilities")!.accounts.length).toBeGreaterThan(0);
    expect(groups.find((group) => group.label === "Equity")!.accounts.length).toBeGreaterThan(0);
  });

  it("holds back the two control accounts, and nothing else", async () => {
    const groups = await codingAccounts(fixture.company.id);
    const offered = ids(groups);

    expect(offered).not.toContain(fixture.system("ACCOUNTS_RECEIVABLE").id);
    expect(offered).not.toContain(fixture.system("ACCOUNTS_PAYABLE").id);
    // Every other system account is still offered — sales tax payable and
    // undeposited funds are ordinary places for a payment to land.
    expect(offered).toContain(fixture.system("SALES_TAX_PAYABLE").id);
    expect(offered).toContain(fixture.system("UNDEPOSITED_FUNDS").id);

    const active = await prisma.account.count({
      where: { companyId: fixture.company.id, isActive: true },
    });
    expect(offered).toHaveLength(active - 2);
  });

  it("leaves out the accounts nobody can post to", async () => {
    const retired = fixture.code("6300");
    await prisma.account.update({ where: { id: retired.id }, data: { isActive: false } });

    expect(ids(await codingAccounts(fixture.company.id))).not.toContain(retired.id);
  });

  it("names a sub-account under its parent", async () => {
    const parent = fixture.code("6200");
    const child = await prisma.account.create({
      data: {
        companyId: fixture.company.id,
        code: "6210",
        name: "Studio",
        type: parent.type,
        subtype: parent.subtype,
        parentId: parent.id,
      },
    });

    const groups = await codingAccounts(fixture.company.id);
    const found = groups
      .flatMap((group) => group.accounts)
      .find((account) => account.id === child.id);
    expect(found?.name).toBe(`${parent.name}:Studio`);
  });

  it("does not see another company's chart", async () => {
    const other = await makeCompanyWithChart("THE PICKLE FARM");
    expect(ids(await codingAccounts(fixture.company.id))).not.toContain(other.code("1500").id);
  });
});

describe("an expense coded outside the profit and loss", () => {
  it("capitalises equipment instead of expensing it", async () => {
    await recordExpense({
      companyId: fixture.company.id,
      kind: "DIRECT",
      date: new Date("2025-07-10"),
      currency: "PHP",
      amount: "48000.00",
      expenseAccountId: fixture.code("1500").id,
      paymentAccountId: fixture.code("1000").id,
      description: "Two treadmills",
      reference: "OR-9001",
      userId: owner.id,
      role: "OWNER",
    });

    const balances = await balancesByAccount({
      companyId: fixture.company.id,
      to: new Date("2025-12-31"),
    });
    const equipment = balances.find((row) => row.accountId === fixture.code("1500").id);
    expect(equipment?.amount.toFixed(2)).toBe("48000.00");

    // And it stays off the profit and loss, which is the whole point.
    const pl = await profitAndLoss({
      companyId: fixture.company.id,
      from: new Date("2025-01-01"),
      to: new Date("2025-12-31"),
    });
    expect(pl.expenses.toFixed(2)).toBe("0.00");
  });
});
