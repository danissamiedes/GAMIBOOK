import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  dayCount,
  MAX_COLUMNS,
  periodColumns,
  profitAndLossByPeriod,
} from "@/lib/reports/profit-loss-by-period";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { columnsTree } from "@/lib/reports/tree";
import { postJournalEntry } from "@/lib/ledger/post";
import { money } from "@/lib/money";
import { makeCompanyWithChart, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day));

/**
 * SPEC §12.1: the standard P&L, cut into columns — by month, and by day.
 *
 * The load-bearing property is that the columns sum to the total and the total
 * matches the report this one is a variant of. A monthly P&L that disagrees
 * with the P&L is worse than no monthly P&L, and the same goes by day.
 */
describe("profit & loss in columns", () => {
  let fixture: Fixture;

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Monthly Co", "PHP");
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  /** Income of `amount` on a date, against cash. */
  const earn = (date: Date, amount: string) =>
    postJournalEntry({
      companyId: fixture.company.id,
      date,
      memo: "Sale",
      sourceType: "MANUAL",
      lines: [
        { accountId: fixture.code("1000").id, debit: amount, credit: "0" },
        { accountId: fixture.code("4000").id, debit: "0", credit: amount },
      ],
    });

  const spend = (date: Date, amount: string) =>
    postJournalEntry({
      companyId: fixture.company.id,
      date,
      memo: "Cost",
      sourceType: "MANUAL",
      lines: [
        { accountId: fixture.code("5000").id, debit: amount, credit: "0" },
        { accountId: fixture.code("1000").id, debit: "0", credit: amount },
      ],
    });

  describe("periodColumns, by month", () => {
    it("gives one whole column per month across a clean period", () => {
      const columns = periodColumns(utc(2026, 0, 1), utc(2026, 2, 31));

      expect(columns).toHaveLength(3);
      expect(columns.map((column) => column.label)).toEqual(["Jan 2026", "Feb 2026", "Mar 2026"]);
      expect(columns.every((column) => column.whole)).toBe(true);
      expect(columns[0].to).toEqual(utc(2026, 0, 31));
      expect(columns[2].to).toEqual(utc(2026, 2, 31));
    });

    it("clips the ends to the period and says so in the header", () => {
      // A column that silently claims to be a whole month it only half is
      // makes the columns stop summing to the total.
      const columns = periodColumns(utc(2026, 0, 15), utc(2026, 2, 10));

      expect(columns).toHaveLength(3);
      expect(columns[0].whole).toBe(false);
      expect(columns[0].label).toBe("Jan 15–Jan 31, 2026");
      expect(columns[1].label).toBe("Feb 2026");
      expect(columns[2].whole).toBe(false);
      expect(columns[2].to).toEqual(utc(2026, 2, 10));
    });

    it("handles a single day and a backwards range", () => {
      expect(periodColumns(utc(2026, 5, 9), utc(2026, 5, 9))).toHaveLength(1);
      expect(periodColumns(utc(2026, 5, 9), utc(2026, 4, 9))).toEqual([]);
    });

    it("counts February correctly in a leap year", () => {
      const columns = periodColumns(utc(2028, 1, 1), utc(2028, 1, 29));
      expect(columns).toHaveLength(1);
      expect(columns[0].whole).toBe(true);
      expect(columns[0].to).toEqual(utc(2028, 1, 29));
    });
  });

  it("puts each posting in its own month, and sums to the period total", async () => {
    await earn(utc(2026, 0, 10), "1000.00");
    await earn(utc(2026, 1, 20), "2000.00");
    await earn(utc(2026, 2, 5), "3000.00");
    await spend(utc(2026, 1, 25), "500.00");

    const report = await profitAndLossByPeriod({
      companyId: fixture.company.id,
      from: utc(2026, 0, 1),
      to: utc(2026, 2, 31),
    });

    expect(report.columns).toHaveLength(3);
    expect(report.income.columns.map((amount) => amount.toFixed(2))).toEqual([
      "1000.00",
      "2000.00",
      "3000.00",
    ]);
    expect(report.income.total.toFixed(2)).toBe("6000.00");
    expect(report.costOfSales.columns.map((amount) => amount.toFixed(2))).toEqual([
      "0.00",
      "500.00",
      "0.00",
    ]);
    expect(report.netIncome.columns.map((amount) => amount.toFixed(2))).toEqual([
      "1000.00",
      "1500.00",
      "3000.00",
    ]);
    expect(report.netIncome.total.toFixed(2)).toBe("5500.00");
  });

  it("agrees with the standard P&L over the same period", async () => {
    await earn(utc(2026, 0, 10), "1234.56");
    await earn(utc(2026, 3, 2), "765.44");
    await spend(utc(2026, 2, 15), "300.00");

    const from = utc(2026, 0, 1);
    const to = utc(2026, 4, 31);
    const [monthly, standard] = await Promise.all([
      profitAndLossByPeriod({ companyId: fixture.company.id, from, to }),
      profitAndLoss({ companyId: fixture.company.id, from, to }),
    ]);

    expect(monthly.income.total.toFixed(2)).toBe(standard.income.toFixed(2));
    expect(monthly.costOfSales.total.toFixed(2)).toBe(standard.costOfSales.toFixed(2));
    expect(monthly.grossProfit.total.toFixed(2)).toBe(standard.grossProfit.toFixed(2));
    expect(monthly.netIncome.total.toFixed(2)).toBe(standard.netIncome.toFixed(2));

    // And the same accounts, in the same order.
    const rowsOf = (codes: string[]) => codes.join(",");
    expect(rowsOf(monthly.sections.flatMap((section) => section.rows.map((row) => row.code)))).toBe(
      rowsOf(standard.sections.flatMap((section) => section.rows.map((row) => row.code))),
    );
  });

  it("every row and section sums across its own months", async () => {
    await earn(utc(2026, 0, 10), "1000.00");
    await earn(utc(2026, 1, 10), "250.25");
    await spend(utc(2026, 0, 11), "99.75");

    const report = await profitAndLossByPeriod({
      companyId: fixture.company.id,
      from: utc(2026, 0, 1),
      to: utc(2026, 1, 28),
    });

    for (const section of report.sections) {
      for (const row of section.rows) {
        const summed = row.columns.reduce((total, amount) => total.plus(amount), money(0));
        expect(row.total.toFixed(2)).toBe(summed.toFixed(2));
      }
      const summed = section.columns.reduce((total, amount) => total.plus(amount), money(0));
      expect(section.total.toFixed(2)).toBe(summed.toFixed(2));
    }
  });

  it("leaves out an account with nothing in any month, unless asked", async () => {
    await earn(utc(2026, 0, 10), "1000.00");

    const period = { companyId: fixture.company.id, from: utc(2026, 0, 1), to: utc(2026, 1, 28) };
    const lean = await profitAndLossByPeriod(period);
    const full = await profitAndLossByPeriod({ ...period, includeZeroRows: true });

    const codes = (report: typeof lean) =>
      report.sections.flatMap((section) => section.rows.map((row) => row.code));
    expect(codes(lean)).toEqual(["4000"]);
    expect(codes(full).length).toBeGreaterThan(1);
  });

  it("ignores postings outside the period and another company's books", async () => {
    await earn(utc(2025, 11, 31), "9999.00");
    await earn(utc(2026, 0, 10), "1000.00");
    await earn(utc(2026, 2, 1), "8888.00");

    const elsewhere = await makeCompanyWithChart("Elsewhere", "PHP");
    await postJournalEntry({
      companyId: elsewhere.company.id,
      date: utc(2026, 0, 15),
      memo: "Not ours",
      sourceType: "MANUAL",
      lines: [
        { accountId: elsewhere.code("1000").id, debit: "5000.00", credit: "0" },
        { accountId: elsewhere.code("4000").id, debit: "0", credit: "5000.00" },
      ],
    });

    const report = await profitAndLossByPeriod({
      companyId: fixture.company.id,
      from: utc(2026, 0, 1),
      to: utc(2026, 1, 28),
    });

    expect(report.income.total.toFixed(2)).toBe("1000.00");
  });

  it("puts a part-month's postings in the part-month column", async () => {
    await earn(utc(2026, 0, 5), "100.00");
    await earn(utc(2026, 0, 20), "200.00");

    const report = await profitAndLossByPeriod({
      companyId: fixture.company.id,
      from: utc(2026, 0, 15),
      to: utc(2026, 1, 15),
    });

    // The 5th is before the period and must not appear anywhere.
    expect(report.columns[0].whole).toBe(false);
    expect(report.income.columns[0].toFixed(2)).toBe("200.00");
    expect(report.income.total.toFixed(2)).toBe("200.00");
  });

  /**
   * SPEC §4.1 on §12.1: a parent that is only a heading.
   *
   * Most charts brought over from other software have parents with nothing
   * posted to them — the postings are all on the leaves. Those parents fall
   * to the zero-row filter, and when a parent goes its children have nowhere
   * to nest, so they flatten and the subtotal that was the whole point of
   * grouping them disappears.
   */
  describe("a parent with nothing posted to it", () => {
    /** `4190 Studio Sales` with two sub-accounts and no postings of its own. */
    const studioSales = async () => {
      const parent = await prisma.account.create({
        data: {
          companyId: fixture.company.id,
          code: "4190",
          name: "Studio Sales",
          type: "INCOME",
          subtype: "INCOME",
        },
      });
      const children = await Promise.all(
        [
          ["4191", "Studio Sales:DAVAO- AERIAL"],
          ["4192", "Studio Sales:DAVAO- DANCE"],
        ].map(([code, name]) =>
          prisma.account.create({
            data: {
              companyId: fixture.company.id,
              code,
              name,
              type: "INCOME" as const,
              subtype: "INCOME" as const,
              parentId: parent.id,
            },
          }),
        ),
      );
      return { parent, children };
    };

    const sell = (accountId: string, date: Date, amount: string) =>
      postJournalEntry({
        companyId: fixture.company.id,
        date,
        memo: "Class",
        sourceType: "MANUAL",
        lines: [
          { accountId: fixture.code("1000").id, debit: amount, credit: "0" },
          { accountId, debit: "0", credit: amount },
        ],
      });

    it("is kept, so its sub-accounts keep their subtotal", async () => {
      const { parent, children } = await studioSales();
      await sell(children[0].id, utc(2026, 11, 17), "800.00");
      await sell(children[1].id, utc(2026, 11, 18), "600.00");

      const report = await profitAndLossByPeriod({
        companyId: fixture.company.id,
        from: utc(2026, 11, 16),
        to: utc(2026, 11, 19),
        grain: "day",
      });
      const income = report.sections.find((section) => section.key === "INCOME")!;

      // The parent is back, reading nil on its own, which is what it is.
      const own = income.rows.find((row) => row.accountId === parent.id);
      expect(own).toBeDefined();
      expect(own!.total.toFixed(2)).toBe("0.00");

      // And the tree now has somewhere to file the children, so the roll-up
      // is printed: 800 + 600 across the days they fell on.
      const lines = columnsTree(income.rows);
      const rollUp = lines.find((line) => line.total);
      expect(rollUp).toBeDefined();
      expect(rollUp!.row.accountId).toBe(parent.id);
      expect(rollUp!.total!.total.toFixed(2)).toBe("1400.00");
      expect(rollUp!.total!.columns.map((amount) => amount.toFixed(2))).toEqual([
        "0.00",
        "800.00",
        "600.00",
        "0.00",
      ]);
      // The children are filed under it rather than standing at the top.
      expect(lines.filter((line) => line.depth === 1)).toHaveLength(2);
    });

    it("stays out when none of its sub-accounts moved either", async () => {
      const { parent } = await studioSales();
      await earn(utc(2026, 11, 17), "100.00");

      const report = await profitAndLossByPeriod({
        companyId: fixture.company.id,
        from: utc(2026, 11, 16),
        to: utc(2026, 11, 19),
        grain: "day",
      });
      const income = report.sections.find((section) => section.key === "INCOME")!;
      expect(income.rows.some((row) => row.accountId === parent.id)).toBe(false);
    });

    it("changes no total: the section is what it always was", async () => {
      const { children } = await studioSales();
      await sell(children[0].id, utc(2026, 11, 17), "800.00");
      await sell(children[1].id, utc(2026, 11, 18), "600.00");
      await earn(utc(2026, 11, 18), "50.00");

      const [daily, plain] = await Promise.all([
        profitAndLossByPeriod({
          companyId: fixture.company.id,
          from: utc(2026, 11, 16),
          to: utc(2026, 11, 19),
          grain: "day",
        }),
        profitAndLoss({
          companyId: fixture.company.id,
          from: utc(2026, 11, 16),
          to: utc(2026, 11, 19),
        }),
      ]);

      expect(daily.income.total.toFixed(2)).toBe("1450.00");
      expect(daily.income.total.toFixed(2)).toBe(plain.income.toFixed(2));
      expect(daily.netIncome.total.toFixed(2)).toBe(plain.netIncome.toFixed(2));
    });
  });

  /**
   * SPEC §12.1: the same report, cut by day.
   *
   * The same load-bearing property — the columns sum to the total, and the
   * total matches the plain P&L — plus the one a daily report adds: every day
   * in the range is a column, posted to or not, so a gap in the books is
   * visible as a gap rather than as a missing column nobody counts.
   */
  describe("by day", () => {
    it("gives one column per day, every day in the range", () => {
      const columns = periodColumns(utc(2026, 11, 16), utc(2026, 11, 22), "day");

      expect(columns).toHaveLength(7);
      expect(columns.every((column) => column.whole)).toBe(true);
      expect(columns.map((column) => column.label)).toEqual([
        "Wed, Dec 16",
        "Thu, Dec 17",
        "Fri, Dec 18",
        "Sat, Dec 19",
        "Sun, Dec 20",
        "Mon, Dec 21",
        "Tue, Dec 22",
      ]);
      // Each column is one day: it begins and ends on itself.
      expect(columns[0].from).toEqual(columns[0].to);
    });

    it("names the year when the range crosses one, and not when it does not", () => {
      const across = periodColumns(utc(2026, 11, 31), utc(2027, 0, 1), "day");
      expect(across.map((column) => column.label)).toEqual([
        "Thu, Dec 31, 2026",
        "Fri, Jan 1, 2027",
      ]);

      const within = periodColumns(utc(2026, 11, 30), utc(2026, 11, 31), "day");
      expect(within.map((column) => column.label)).toEqual(["Wed, Dec 30", "Thu, Dec 31"]);
    });

    it("keeps a day with nothing posted as a column of its own", async () => {
      await earn(utc(2026, 11, 16), "500.00");
      await earn(utc(2026, 11, 18), "250.00");

      const report = await profitAndLossByPeriod({
        companyId: fixture.company.id,
        from: utc(2026, 11, 16),
        to: utc(2026, 11, 19),
        grain: "day",
      });

      expect(report.columns).toHaveLength(4);
      expect(report.income.columns.map((amount) => amount.toFixed(2))).toEqual([
        "500.00",
        "0.00",
        "250.00",
        "0.00",
      ]);
    });

    it("puts each posting on its own day, and the days sum to the total", async () => {
      await earn(utc(2026, 11, 16), "500.00");
      await earn(utc(2026, 11, 16), "100.00");
      await earn(utc(2026, 11, 18), "250.00");
      await spend(utc(2026, 11, 18), "90.00");

      const report = await profitAndLossByPeriod({
        companyId: fixture.company.id,
        from: utc(2026, 11, 16),
        to: utc(2026, 11, 22),
        grain: "day",
      });

      expect(report.income.columns[0].toFixed(2)).toBe("600.00");
      expect(report.income.columns[2].toFixed(2)).toBe("250.00");
      expect(report.costOfSales.columns[2].toFixed(2)).toBe("90.00");
      expect(report.netIncome.columns[2].toFixed(2)).toBe("160.00");

      // Across equals down, which is the whole arithmetic of a columnar report.
      const summed = report.netIncome.columns.reduce(
        (total, amount) => total.plus(amount),
        money(0),
      );
      expect(summed.toFixed(2)).toBe(report.netIncome.total.toFixed(2));
      expect(report.netIncome.total.toFixed(2)).toBe("760.00");
    });

    it("agrees with the plain P&L over the same period", async () => {
      await earn(utc(2026, 11, 16), "500.00");
      await spend(utc(2026, 11, 17), "125.50");
      await earn(utc(2026, 11, 22), "40.25");

      const from = utc(2026, 11, 16);
      const to = utc(2026, 11, 22);
      const [daily, plain] = await Promise.all([
        profitAndLossByPeriod({ companyId: fixture.company.id, from, to, grain: "day" }),
        profitAndLoss({ companyId: fixture.company.id, from, to }),
      ]);

      expect(daily.netIncome.total.toFixed(2)).toBe(plain.netIncome.toFixed(2));
      expect(daily.income.total.toFixed(2)).toBe(plain.income.toFixed(2));
    });

    it("leaves a posting outside the range out of every column", async () => {
      await earn(utc(2026, 11, 15), "999.00");
      await earn(utc(2026, 11, 17), "10.00");

      const report = await profitAndLossByPeriod({
        companyId: fixture.company.id,
        from: utc(2026, 11, 16),
        to: utc(2026, 11, 18),
        grain: "day",
      });

      expect(report.income.total.toFixed(2)).toBe("10.00");
    });

    it("counts the days a range needs, and stops drawing past the cap", () => {
      expect(dayCount(utc(2026, 11, 16), utc(2026, 11, 22))).toBe(7);
      expect(dayCount(utc(2026, 11, 16), utc(2026, 11, 16))).toBe(1);
      // Backwards is not a negative number of days.
      expect(dayCount(utc(2026, 11, 22), utc(2026, 11, 16))).toBe(0);

      // Three years asked for, four hundred columns drawn: the page checks
      // dayCount first and says so rather than printing a truncated table.
      const columns = periodColumns(utc(2026, 0, 1), utc(2028, 11, 31), "day");
      expect(columns).toHaveLength(MAX_COLUMNS);
    });
  });
});
