import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { balanceSheet } from "@/lib/reports/balance-sheet";
import { brandingFor } from "@/lib/pdf/render";
import { renderReportPdf } from "@/lib/pdf/report";
import { formatMoney } from "@/lib/currency";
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

  const amount = (value: { toFixed: (n: number) => string }) =>
    formatMoney(value.toFixed(2), company.baseCurrency);

  const rows: string[][] = [];

  // Sub-accounts under their parent, with the parent's roll-up printed after
  // them. Every group total is unchanged — it still adds the account lines.
  const addRows = (accountRows: AccountBalanceRow[]) => {
    for (const { row, depth, total } of amountTree(accountRows)) {
      rows.push(
        total
          ? ["", `   ${totalLabel(row)}`, amount(total)]
          : [`   ${row.code}`, depth === 1 ? `   ${row.name}` : row.name, amount(row.amount)],
      );
    }
  };

  const group = (
    label: string,
    g: { rows: AccountBalanceRow[]; total: { toFixed: (n: number) => string } },
  ) => {
    if (g.rows.length === 0) return;
    rows.push([label.toUpperCase(), "", ""]);
    addRows(g.rows);
    rows.push(["", `Total ${label.toLowerCase()}`, amount(g.total)]);
  };

  // Current assets, led by cash with a total of its own — the same shape as
  // the screen, so a printed copy answers the same question.
  if (report.assets.current.rows.length > 0) {
    rows.push(["CURRENT ASSETS", "", ""]);
    if (report.assets.current.cash.rows.length > 0) {
      rows.push(["", "Cash", ""]);
      addRows(report.assets.current.cash.rows);
      rows.push(["", "Total cash", amount(report.assets.current.cash.total)]);
    }
    if (report.assets.current.other.rows.length > 0) {
      // Named, so what follows the cash total is not read as more of it.
      if (report.assets.current.cash.rows.length > 0) rows.push(["", "Other current assets", ""]);
      addRows(report.assets.current.other.rows);
    }
    rows.push(["", "Total current assets", amount(report.assets.current.total)]);
  }
  group("Fixed assets", report.assets.fixed);
  rows.push(["", "TOTAL ASSETS", amount(report.assets.total)]);
  group("Current liabilities", report.liabilities.current);
  group("Long-term liabilities", report.liabilities.longTerm);
  rows.push(["", "Total liabilities", amount(report.liabilities.total)]);
  rows.push(["EQUITY", "", ""]);
  addRows(report.equity.accounts);
  rows.push(["", "Opening balance equity", amount(report.equity.openingBalanceEquity)]);
  rows.push(["", "Retained earnings", amount(report.equity.retainedEarnings)]);
  rows.push([
    "",
    `Net income since ${formatAccountingDate(report.fiscalYearStart)}`,
    amount(report.equity.netIncome),
  ]);
  rows.push(["", "Total equity", amount(report.equity.total)]);

  const bytes = await renderReportPdf(await brandingFor(scope.companyId), {
    title: "Balance Sheet",
    subtitle: `As at ${formatAccountingDate(asOf)} · ${company.baseCurrency}`,
    columns: [
      { label: "Code", width: 60 },
      { label: "Account" },
      { label: "Amount", width: 110, align: "right" },
    ],
    rows,
    totalRow: ["", "TOTAL LIABILITIES AND EQUITY", amount(report.liabilitiesAndEquity)],
    note: report.balanced
      ? "Assets equal liabilities and equity to the cent."
      : `OUT OF BALANCE by ${report.difference.toFixed(2)} — do not rely on this report.`,
  });

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="BalanceSheet-${isoDate(asOf)}.pdf"`,
    },
  });
}
