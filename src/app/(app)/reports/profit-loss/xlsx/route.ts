import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { amountTree, totalLabel } from "@/lib/reports/tree";
import { fiscalYearStart, formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/**
 * The profit and loss as a workbook, in the order the statement is read:
 * income, cost of sales, gross profit, expenses, operating income, then
 * whatever sits outside the trade.
 */
export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const to = parseAccountingDate(url.searchParams.get("to") ?? "") ?? today();
  const from =
    parseAccountingDate(url.searchParams.get("from") ?? "") ??
    fiscalYearStart(to, company.fiscalYearStartMonth);

  const report = await profitAndLoss({ companyId: scope.companyId, from, to });

  const rows: SheetRow[] = [];
  const milestone = (label: string, amount: { toFixed(n: number): string }) =>
    rows.push({ cells: [null, label, cellNumber(amount)], style: "total" });

  const section = (key: (typeof report.sections)[number]["key"]) => {
    const found = report.sections.find((candidate) => candidate.key === key);
    if (!found || found.rows.length === 0) return;
    rows.push({ cells: [null, found.label], style: "group" });
    for (const { row, depth, total } of amountTree(found.rows)) {
      rows.push(
        total
          ? { cells: [null, totalLabel(row), cellNumber(total)], indent: 1 + depth }
          : { cells: [row.code, row.name, cellNumber(row.amount)], indent: 1 + depth },
      );
    }
    rows.push({ cells: [null, `Total ${found.label}`, cellNumber(found.total)], style: "subtotal", indent: 1 });
  };

  section("INCOME");
  section("COST_OF_SALES");
  milestone("Gross profit", report.grossProfit);
  section("EXPENSES");
  milestone("Operating income", report.operatingIncome);
  section("OTHER_INCOME");
  section("OTHER_EXPENSE");
  milestone("Net income", report.netIncome);

  return xlsxResponse(
    {
      name: "Profit & Loss",
      title: company.name,
      subtitles: [
        "Profit & Loss (accrual basis)",
        `${formatAccountingDate(from)} to ${formatAccountingDate(to)}`,
        `Amounts in ${company.baseCurrency}`,
      ],
      columns: [
        { label: "Code", kind: "text", width: 10 },
        { label: "Account", kind: "text", width: 46 },
        { label: "Amount", kind: "money" },
      ],
      indentColumn: 2,
      rows,
    },
    `ProfitAndLoss-${isoDate(from)}-to-${isoDate(to)}.xlsx`,
  );
}
