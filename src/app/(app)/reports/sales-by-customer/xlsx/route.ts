import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { salesByCustomer } from "@/lib/reports/sales-by-customer";
import { fiscalYearStart, formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/** Sales by customer as a workbook. */
export async function GET(request: Request) {
  const scope = await sectionScope("SALES");
  const url = new URL(request.url);

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const to = parseAccountingDate(url.searchParams.get("to") ?? "") ?? today();
  const from =
    parseAccountingDate(url.searchParams.get("from") ?? "") ??
    fiscalYearStart(to, company.fiscalYearStartMonth);

  const report = await salesByCustomer({ companyId: scope.companyId, from, to });

  const rows: SheetRow[] = report.rows.map((row) => ({
    cells: [
      row.customerName,
      row.currency,
      row.invoiceCount,
      cellNumber(row.invoiced),
      cellNumber(row.paid),
      cellNumber(row.outstanding),
    ],
  }));
  rows.push({
    cells: [
      "Total",
      null,
      report.totals.invoiceCount,
      cellNumber(report.totals.invoiced),
      cellNumber(report.totals.paid),
      cellNumber(report.totals.outstanding),
    ],
    style: "total",
  });

  return xlsxResponse(
    {
      name: "Sales by customer",
      title: company.name,
      subtitles: [
        "Sales by customer",
        `${formatAccountingDate(from)} to ${formatAccountingDate(to)}`,
        `Amounts in ${company.baseCurrency}`,
      ],
      columns: [
        { label: "Customer", kind: "text", width: 34 },
        { label: "Invoiced in", kind: "text", width: 12 },
        { label: "Invoices", kind: "number" },
        { label: "Invoiced", kind: "money" },
        { label: "Paid", kind: "money" },
        { label: "Outstanding", kind: "money" },
      ],
      rows,
    },
    `SalesByCustomer-${isoDate(from)}-to-${isoDate(to)}.xlsx`,
  );
}
