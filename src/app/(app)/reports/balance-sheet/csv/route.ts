import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { balanceSheet } from "@/lib/reports/balance-sheet";
import { csvResponse } from "@/lib/reports/csv";
import type { AccountBalanceRow } from "@/lib/reports/balances";
import { amountTree, totalLabel } from "@/lib/reports/tree";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";

export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);
  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();

  const [company, report] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    balanceSheet({ companyId: scope.companyId, asOf }),
  ]);

  const rows: unknown[][] = [
    [company.name],
    ["Balance Sheet"],
    [`As at ${formatAccountingDate(asOf)}`],
    [`Amounts in ${company.baseCurrency}`],
    [],
    ["Section", "Code", "Account", "Amount"],
  ];

  // Sub-accounts follow their parent, indented, with the parent's roll-up
  // after them. Group totals are unchanged: they still add the account lines.
  const addRows = (section: string, accountRows: AccountBalanceRow[]) => {
    for (const { row, depth, total } of amountTree(accountRows)) {
      rows.push(
        total
          ? [section, "", totalLabel(row), total.toFixed(2)]
          : [section, row.code, depth === 1 ? `  ${row.name}` : row.name, row.amount.toFixed(2)],
      );
    }
  };

  const addGroup = (
    label: string,
    group: { rows: AccountBalanceRow[]; total: { toFixed: (n: number) => string } },
  ) => {
    addRows(label.charAt(0).toUpperCase() + label.slice(1), group.rows);
    rows.push([`Total ${label}`, "", "", group.total.toFixed(2)]);
  };

  // Cash first and counted on its own, the way the screen shows it. The
  // section column carries "Cash" so a spreadsheet can filter on it.
  if (report.assets.current.cash.rows.length > 0) {
    addGroup("cash", report.assets.current.cash);
  }
  addRows("Current assets", report.assets.current.other.rows);
  rows.push(["Total current assets", "", "", report.assets.current.total.toFixed(2)]);
  addGroup("Fixed assets", report.assets.fixed);
  rows.push(["Total assets", "", "", report.assets.total.toFixed(2)]);
  rows.push([]);
  addGroup("Current liabilities", report.liabilities.current);
  addGroup("Long-term liabilities", report.liabilities.longTerm);
  rows.push(["Total liabilities", "", "", report.liabilities.total.toFixed(2)]);
  rows.push([]);
  addRows("Equity", report.equity.accounts);
  rows.push(["Equity", "", "Opening balance equity", report.equity.openingBalanceEquity.toFixed(2)]);
  rows.push(["Equity", "", "Retained earnings", report.equity.retainedEarnings.toFixed(2)]);
  rows.push(["Equity", "", "  of which posted to the account", report.equity.retainedEarningsPosted.toFixed(2)]);
  rows.push(["Equity", "", "  of which prior years' profit", report.equity.priorYearEarnings.toFixed(2)]);
  rows.push([
    "Equity",
    "",
    `Net income since ${formatAccountingDate(report.fiscalYearStart)}`,
    report.equity.netIncome.toFixed(2),
  ]);
  rows.push(["Total equity", "", "", report.equity.total.toFixed(2)]);
  rows.push([]);
  rows.push(["Total liabilities and equity", "", "", report.liabilitiesAndEquity.toFixed(2)]);
  rows.push(["Balances", "", "", report.balanced ? "yes" : `NO — out by ${report.difference.toFixed(2)}`]);

  return csvResponse(rows, `BalanceSheet-${isoDate(asOf)}.csv`);
}
