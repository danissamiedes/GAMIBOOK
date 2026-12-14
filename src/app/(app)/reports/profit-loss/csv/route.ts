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

  for (const section of report.sections) {
    // Sub-accounts follow their parent, each with its name indented and the
    // parent's roll-up spelled out, so a spreadsheet shows the same grouping
    // as the screen without anyone re-deriving it from the codes.
    for (const { row, depth, total } of amountTree(section.rows)) {
      rows.push(
        total
          ? [section.label, "", totalLabel(row), total.toFixed(2)]
          : [section.label, row.code, depth === 1 ? `  ${row.name}` : row.name, row.amount.toFixed(2)],
      );
    }
    if (section.rows.length > 0) {
      rows.push([`Total ${section.label}`, "", "", section.total.toFixed(2)]);
    }
  }

  rows.push([]);
  rows.push(["Gross profit", "", "", report.grossProfit.toFixed(2)]);
  rows.push(["Operating income", "", "", report.operatingIncome.toFixed(2)]);
  rows.push(["Net income", "", "", report.netIncome.toFixed(2)]);

  return csvResponse(rows, `ProfitAndLoss-${isoDate(from)}-to-${isoDate(to)}.csv`);
}
