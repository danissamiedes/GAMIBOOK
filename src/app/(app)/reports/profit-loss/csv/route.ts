import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { csvResponse } from "@/lib/reports/csv";
import { amountTree, totalLabel } from "@/lib/reports/tree";
import { fiscalYearStart, formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";

export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const to = parseAccountingDate(url.searchParams.get("to") ?? "") ?? today();
  const from =
    parseAccountingDate(url.searchParams.get("from") ?? "") ??
    fiscalYearStart(to, company.fiscalYearStartMonth);

  const report = await profitAndLoss({ companyId: scope.companyId, from, to });

  const rows: unknown[][] = [
    [company.name],
    ["Profit & Loss (accrual basis)"],
    [`${formatAccountingDate(from)} to ${formatAccountingDate(to)}`],
    [`Amounts in ${company.baseCurrency}`],
    [],
    ["Section", "Code", "Account", "Amount"],
  ];

  // Income, cost of sales, GROSS PROFIT, expenses, OPERATING INCOME, then
  // whatever is outside the trade — the order the statement is read in. A
  // gross profit printed after the expenses is not gross profit.
  const section = (key: (typeof report.sections)[number]["key"]) => {
    const found = report.sections.find((candidate) => candidate.key === key);
    if (!found || found.rows.length === 0) return;
    for (const { row, depth, total } of amountTree(found.rows)) {
      rows.push(
        total
          ? [found.label, "", totalLabel(row), total.toFixed(2)]
          : [found.label, row.code, depth === 1 ? `  ${row.name}` : row.name, row.amount.toFixed(2)],
      );
    }
    rows.push([`Total ${found.label}`, "", "", found.total.toFixed(2)]);
  };

  section("INCOME");
  section("COST_OF_SALES");
  rows.push(["Gross profit", "", "", report.grossProfit.toFixed(2)]);
  section("EXPENSES");
  rows.push(["Operating income", "", "", report.operatingIncome.toFixed(2)]);
  section("OTHER_INCOME");
  section("OTHER_EXPENSE");
  rows.push(["Net income", "", "", report.netIncome.toFixed(2)]);

  return csvResponse(rows, `ProfitAndLoss-${isoDate(from)}-to-${isoDate(to)}.csv`);
}
