import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { profitAndLossByMonth } from "@/lib/reports/profit-loss-by-month";
import { csvResponse } from "@/lib/reports/csv";
import { seriesTree, totalLabel } from "@/lib/reports/tree";
import { fiscalYearStart, formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";

/**
 * The monthly P&L as a spreadsheet: the same columns the screen shows, in the
 * same order, so a total typed into a workbook next to it lines up.
 */
export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const to = parseAccountingDate(url.searchParams.get("to") ?? "") ?? today();
  const from =
    parseAccountingDate(url.searchParams.get("from") ?? "") ??
    fiscalYearStart(to, company.fiscalYearStartMonth);

  const report = await profitAndLossByMonth({ companyId: scope.companyId, from, to });

  const rows: unknown[][] = [
    [company.name],
    ["Profit & Loss by month (accrual basis)"],
    [`${formatAccountingDate(from)} to ${formatAccountingDate(to)}`],
    [`Amounts in ${company.baseCurrency}`],
    [],
    ["Section", "Code", "Account", ...report.months.map((month) => month.label), "Total"],
  ];

  const line = (
    section: string,
    code: string,
    name: string,
    series: { months: { toFixed(places: number): string }[]; total: { toFixed(places: number): string } },
  ) => [
    section,
    code,
    name,
    ...series.months.map((amount) => amount.toFixed(2)),
    series.total.toFixed(2),
  ];

  // Income, cost of sales, GROSS PROFIT, expenses, OPERATING INCOME, then
  // whatever is outside the trade — the order the statement is read in. A
  // gross profit printed after the expenses is not gross profit.
  const section = (key: (typeof report.sections)[number]["key"]) => {
    const found = report.sections.find((candidate) => candidate.key === key);
    if (!found || found.rows.length === 0) return;
    for (const { row, depth, total } of seriesTree(found.rows)) {
      rows.push(
        total
          ? line(found.label, "", totalLabel(row), total)
          : line(found.label, row.code, depth === 1 ? `  ${row.name}` : row.name, row),
      );
    }
    rows.push(line(`Total ${found.label}`, "", "", found));
  };

  section("INCOME");
  section("COST_OF_SALES");
  rows.push(line("Gross profit", "", "", report.grossProfit));
  section("EXPENSES");
  rows.push(line("Operating income", "", "", report.operatingIncome));
  section("OTHER_INCOME");
  section("OTHER_EXPENSE");
  rows.push(line("Net income", "", "", report.netIncome));

  return csvResponse(rows, `ProfitAndLossByMonth-${isoDate(from)}-to-${isoDate(to)}.csv`);
}
