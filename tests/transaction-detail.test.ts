import { beforeEach, describe, expect, it } from "vitest";
import { postJournalEntry } from "@/lib/ledger/post";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import {
  parseAccountIds,
  transactionDetail,
  DETAIL_LINE_CAP,
} from "@/lib/reports/transaction-detail";
import { accountDrill, drill } from "@/lib/reports/drill";
import { makeCompanyWithChart, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * The lines behind a total on a statement (SPEC §12).
 *
 * A figure on the profit and loss or the balance sheet is a sum of journal
 * lines, and clicking it has to land on exactly those lines over exactly that
 * period. Two things have to hold for that to be worth anything: the detail's
 * own subtotals must agree with the report it was opened from, even when the
 * list of lines is capped, and the period must be the column's period and not
 * the whole year.
 */

let fixture: Fixture;

beforeEach(async () => {
  await resetDatabase();
  fixture = await makeCompanyWithChart("THE PICKLE FARM");
});

const date = (month: number, day: number) => new Date(Date.UTC(2026, month - 1, day));

async function post(
  on: Date,
  memo: string,
  lines: { code: string; debit?: string; credit?: string }[],
) {
  await postJournalEntry({
    companyId: fixture.company.id,
    date: on,
    memo,
    sourceType: "MANUAL",
    role: "OWNER",
    lines: lines.map((line) => ({
      accountId: fixture.code(line.code).id,
      debit: line.debit ?? "0",
      credit: line.credit ?? "0",
    })),
  });
}

/** Rent and utilities over three months, paid from the bank. */
async function postSomeExpenses() {
  await post(date(1, 10), "January rent", [
    { code: "6200", debit: "10000.00" },
    { code: "1000", credit: "10000.00" },
  ]);
  await post(date(2, 10), "February rent", [
    { code: "6200", debit: "10000.00" },
    { code: "1000", credit: "10000.00" },
  ]);
  await post(date(2, 20), "February power", [
    { code: "6250", debit: "2500.00" },
    { code: "1000", credit: "2500.00" },
  ]);
  await post(date(3, 5), "March power", [
    { code: "6250", debit: "1500.00" },
    { code: "1000", credit: "1500.00" },
  ]);
}

describe("the lines behind a figure", () => {
  it("groups by account and states each account's own figure", async () => {
    await postSomeExpenses();

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("6250").id, fixture.code("6200").id],
      from: date(1, 1),
      to: date(12, 31),
    });

    // Ordered by code, not by the order the link happened to list them in.
    expect(detail.groups.map((group) => group.code)).toEqual(["6200", "6250"]);
    expect(detail.groups[0].name).toBe("Rent");
    expect(detail.groups[0].amount.toFixed(2)).toBe("20000.00");
    expect(detail.groups[0].rows).toHaveLength(2);
    expect(detail.groups[1].amount.toFixed(2)).toBe("4000.00");
    expect(detail.groups[1].rows.map((row) => row.memo)).toEqual([
      "February power",
      "March power",
    ]);
    expect(detail.totalDebit.toFixed(2)).toBe("24000.00");
    expect(detail.totalCredit.toFixed(2)).toBe("0.00");
    expect(detail.net?.toFixed(2)).toBe("24000.00");
    expect(detail.truncated).toBe(false);
  });

  it("totals to the same figure the report prints", async () => {
    await postSomeExpenses();

    const report = await profitAndLoss({
      companyId: fixture.company.id,
      from: date(1, 1),
      to: date(12, 31),
    });
    const expenses = report.sections.find((section) => section.key === "EXPENSES")!;

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: expenses.rows.map((row) => row.accountId),
      from: date(1, 1),
      to: date(12, 31),
    });

    expect(detail.net?.toFixed(2)).toBe(expenses.total.toFixed(2));
  });

  it("states an income account's figure on its own side, not as a debit balance", async () => {
    await post(date(4, 1), "Jar sales", [
      { code: "1000", debit: "7000.00" },
      { code: "4000", credit: "7000.00" },
    ]);

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("4000").id],
      from: date(1, 1),
      to: date(12, 31),
    });

    expect(detail.groups[0].amount.toFixed(2)).toBe("7000.00");
    expect(detail.groups[0].credit.toFixed(2)).toBe("7000.00");
    expect(detail.net?.toFixed(2)).toBe("7000.00");
  });

  it("claims no net for a set whose accounts sit on opposite sides", async () => {
    await postSomeExpenses();
    await post(date(4, 1), "Jar sales", [
      { code: "1000", debit: "7000.00" },
      { code: "4000", credit: "7000.00" },
    ]);

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("4000").id, fixture.code("6200").id],
      from: date(1, 1),
      to: date(12, 31),
    });

    // Income plus costs is not a figure on any statement, so it is not stated.
    expect(detail.net).toBeNull();
    expect(detail.totalDebit.toFixed(2)).toBe("20000.00");
    expect(detail.totalCredit.toFixed(2)).toBe("7000.00");
  });

  it("shows only the period the figure was clicked in", async () => {
    await postSomeExpenses();

    const february = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("6200").id, fixture.code("6250").id],
      from: date(2, 1),
      to: date(2, 28),
    });

    expect(february.net?.toFixed(2)).toBe("12500.00");
    expect(february.lineCount).toBe(2);
    expect(february.groups.flatMap((group) => group.rows).map((row) => row.memo)).toEqual([
      "February rent",
      "February power",
    ]);
  });

  it("reads a balance-sheet figure as everything up to the date", async () => {
    await postSomeExpenses();

    const asOf = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("1000").id],
      to: date(2, 28),
    });

    // No `from`: the bank's balance is every line since the books opened.
    expect(asOf.groups[0].amount.toFixed(2)).toBe("-22500.00");
    expect(asOf.lineCount).toBe(3);
  });

  it("ignores an account that belongs to another company", async () => {
    await postSomeExpenses();
    const other = await makeCompanyWithChart("KASAGAMI APARTMENTS");

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("6200").id, other.code("6200").id],
      from: date(1, 1),
      to: date(12, 31),
    });

    expect(detail.groups).toHaveLength(1);
    expect(detail.groups[0].accountId).toBe(fixture.code("6200").id);
  });

  it("returns nothing at all when no id resolves in this company", async () => {
    const other = await makeCompanyWithChart("BOOKKEEPING POINT");

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [other.code("6200").id],
      from: date(1, 1),
      to: date(12, 31),
    });

    expect(detail.groups).toEqual([]);
    expect(detail.lineCount).toBe(0);
  });

  it("caps the lines it prints but still totals every one of them", async () => {
    for (let day = 1; day <= 6; day += 1) {
      await post(date(5, day), `Power ${day}`, [
        { code: "6250", debit: "100.00" },
        { code: "1000", credit: "100.00" },
      ]);
    }

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("6250").id],
      from: date(1, 1),
      to: date(12, 31),
      limit: 2,
    });

    expect(detail.groups[0].rows).toHaveLength(2);
    expect(detail.truncated).toBe(true);
    expect(detail.lineCount).toBe(6);
    // The figure is the ledger's, not the sum of the two rows on screen.
    expect(detail.groups[0].amount.toFixed(2)).toBe("600.00");
    expect(DETAIL_LINE_CAP).toBeGreaterThan(2);
  });

  it("names the party on a line that carries one", async () => {
    const vendor = await prisma.vendor.create({
      data: {
        companyId: fixture.company.id,
        kind: "REGULAR",
        name: "Barrel Supply Co",
        defaultCurrency: "PHP",
      },
    });
    await postJournalEntry({
      companyId: fixture.company.id,
      date: date(6, 1),
      memo: "Barrels",
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("6100").id, debit: "900.00", credit: "0" },
        {
          accountId: fixture.system("ACCOUNTS_PAYABLE").id,
          debit: "0",
          credit: "900.00",
          vendorId: vendor.id,
        },
      ],
    });

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.system("ACCOUNTS_PAYABLE").id],
      from: date(1, 1),
      to: date(12, 31),
    });

    expect(detail.groups[0].rows[0].partyName).toBe("Barrel Supply Co");
  });
});

describe("the ids a drill-down link carries", () => {
  it("trims, drops blanks and keeps each id once", () => {
    expect(parseAccountIds("a, b ,,a,  c")).toEqual(["a", "b", "c"]);
  });

  it("is nothing when the link carries nothing", () => {
    expect(parseAccountIds(undefined)).toEqual([]);
    expect(parseAccountIds("")).toEqual([]);
    expect(parseAccountIds(" , ")).toEqual([]);
  });

  it("will not read an unbounded list", () => {
    const ids = Array.from({ length: 500 }, (_, index) => `id-${index}`);
    expect(parseAccountIds(ids.join(","))).toHaveLength(200);
  });
});

describe("where a figure leads", () => {
  const range = { from: date(2, 1), to: date(2, 28) };

  it("sends a single account to its own detail screen", () => {
    expect(drill(["acc-1"], range, "Rent")).toBe(
      "/reports/account/acc-1?to=2026-02-28&from=2026-02-01",
    );
    expect(accountDrill("acc-1", range)).toBe(drill(["acc-1"], range, "Rent"));
  });

  it("sends several accounts to transaction detail, carrying the figure's name", () => {
    expect(drill(["acc-1", "acc-2"], range, "Total expenses")).toBe(
      "/reports/transactions?accounts=acc-1,acc-2&title=Total%20expenses&to=2026-02-28&from=2026-02-01",
    );
  });

  it("leaves a balance-sheet figure open at the start", () => {
    expect(drill(["acc-1", "acc-2"], { to: date(12, 31) }, "Total assets")).toBe(
      "/reports/transactions?accounts=acc-1,acc-2&title=Total%20assets&to=2026-12-31",
    );
  });

  it("is not a link when no account is behind the figure", () => {
    expect(drill([], range, "Retained earnings")).toBeNull();
  });

  it("counts an account named twice once", () => {
    expect(drill(["acc-1", "acc-1"], range, "Rent")).toBe(
      "/reports/account/acc-1?to=2026-02-28&from=2026-02-01",
    );
  });
});
