import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { balanceSheet } from "@/lib/reports/balance-sheet";
import type { AccountBalanceRow } from "@/lib/reports/balances";
import { amountTree, totalLabel } from "@/lib/reports/tree";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/**
 * The balance sheet as a workbook, laid out the way the page lays it out:
 * assets, then liabilities and equity, each group's accounts indented under
 * its heading with the group's total ruled off below them.
 */
export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);
  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();

  const [company, report] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    balanceSheet({ companyId: scope.companyId, asOf }),
  ]);

  const rows: SheetRow[] = [];
  const heading = (label: string) => rows.push({ cells: [null, label], style: "group" });
  const line = (code: string, name: string, amount: { toFixed(n: number): string }, indent: number) =>
    rows.push({ cells: [code, name, cellNumber(amount)], indent });
  const totalRow = (
    label: string,
    amount: { toFixed(n: number): string },
    style: "subtotal" | "total",
    indent = 1,
  ) => rows.push({ cells: [null, label, cellNumber(amount)], style, indent });

  // Sub-accounts sit under their parent, indented, with the parent's roll-up
  // after them — the same tree the screen draws.
  const accounts = (accountRows: AccountBalanceRow[], base: number) => {
    for (const { row, depth, total } of amountTree(accountRows)) {
      if (total) rows.push({ cells: [null, totalLabel(row), cellNumber(total)], indent: base + depth });
      else line(row.code, row.name, row.amount, base + depth);
    }
  };

  heading("Assets");
  heading("Current assets");
  if (report.assets.current.cash.rows.length > 0) {
    accounts(report.assets.current.cash.rows, 2);
    totalRow("Total cash", report.assets.current.cash.total, "subtotal", 2);
  }
  accounts(report.assets.current.other.rows, 2);
  totalRow("Total current assets", report.assets.current.total, "subtotal");
  heading("Fixed assets");
  accounts(report.assets.fixed.rows, 2);
  totalRow("Total fixed assets", report.assets.fixed.total, "subtotal");
  totalRow("Total assets", report.assets.total, "total", 0);

  rows.push({ cells: [] });
  heading("Liabilities and equity");
  heading("Current liabilities");
  accounts(report.liabilities.current.rows, 2);
  totalRow("Total current liabilities", report.liabilities.current.total, "subtotal");
  heading("Long-term liabilities");
  accounts(report.liabilities.longTerm.rows, 2);
  totalRow("Total long-term liabilities", report.liabilities.longTerm.total, "subtotal");
  totalRow("Total liabilities", report.liabilities.total, "subtotal", 0);

  heading("Equity");
  accounts(report.equity.accounts, 2);
  line("", "Opening balance equity", report.equity.openingBalanceEquity, 2);
  line("", "Retained earnings", report.equity.retainedEarnings, 2);
  // The two halves of retained earnings, because a figure nobody can take
  // apart is a figure nobody trusts.
  line("", "of which posted to the account", report.equity.retainedEarningsPosted, 3);
  line("", "of which prior years' profit", report.equity.priorYearEarnings, 3);
  line(
    "",
    `Net income since ${formatAccountingDate(report.fiscalYearStart)}`,
    report.equity.netIncome,
    2,
  );
  totalRow("Total equity", report.equity.total, "subtotal");
  totalRow("Total liabilities and equity", report.liabilitiesAndEquity, "total", 0);

  if (!report.balanced) {
    rows.push({
      cells: [null, `Out of balance by ${report.difference.toFixed(2)} — investigate`],
      style: "note",
    });
  }

  return xlsxResponse(
    {
      name: "Balance Sheet",
      title: company.name,
      subtitles: [
        "Balance Sheet",
        `As at ${formatAccountingDate(asOf)}`,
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
    `BalanceSheet-${isoDate(asOf)}.xlsx`,
  );
}
