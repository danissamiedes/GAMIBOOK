import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { brandingFor } from "@/lib/pdf/render";
import { renderReportPdf } from "@/lib/pdf/report";
import { formatMoney } from "@/lib/currency";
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
  const amount = (value: { toFixed: (n: number) => string }) =>
    formatMoney(value.toFixed(2), company.baseCurrency);

  const rows: string[][] = [];

  // Income, cost of sales, GROSS PROFIT, expenses, OPERATING INCOME, then
  // whatever is outside the trade — the order the statement is read in. A
  // gross profit printed after the expenses is not gross profit.
  const section = (key: (typeof report.sections)[number]["key"]) => {
    const found = report.sections.find((candidate) => candidate.key === key);
    if (!found || found.rows.length === 0) return;
    rows.push([found.label.toUpperCase(), "", ""]);
    for (const { row, depth, total } of amountTree(found.rows)) {
      rows.push(
        total
          ? ["", `   ${totalLabel(row)}`, amount(total)]
          : [`   ${row.code}`, depth === 1 ? `   ${row.name}` : row.name, amount(row.amount)],
      );
    }
    rows.push(["", `Total ${found.label.toLowerCase()}`, amount(found.total)]);
  };

  section("INCOME");
  section("COST_OF_SALES");
  rows.push(["", "Gross profit", amount(report.grossProfit)]);
  section("EXPENSES");
  rows.push(["", "Operating income", amount(report.operatingIncome)]);
  section("OTHER_INCOME");
  section("OTHER_EXPENSE");

  const bytes = await renderReportPdf(await brandingFor(scope.companyId), {
    title: "Profit & Loss",
    subtitle: `${formatAccountingDate(from)} to ${formatAccountingDate(to)} · accrual basis · ${company.baseCurrency}`,
    columns: [
      { label: "Code", width: 60 },
      { label: "Account" },
      { label: "Amount", width: 110, align: "right" },
    ],
    rows,
    totalRow: ["", "Net income", amount(report.netIncome)],
  });

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="ProfitAndLoss-${isoDate(from)}-to-${isoDate(to)}.pdf"`,
    },
  });
}
