import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { csvResponse } from "@/lib/reports/csv";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { openInvoices } from "@/lib/reports/unpaid";

/** The open invoices report as a file, exactly as the screen reads it. */
export async function GET(request: Request) {
  const scope = await sectionScope("SALES");
  const url = new URL(request.url);
  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();
  const customerId = url.searchParams.get("customerId") || null;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const report = await openInvoices({
    companyId: scope.companyId,
    asOf,
    baseCurrency: company.baseCurrency,
    customerId,
  });

  const rows: unknown[][] = [
    [company.name],
    ["Open Invoices"],
    [`As at ${formatAccountingDate(asOf)}`],
    [`Totals in ${company.baseCurrency}`],
    [],
    ["Customer", "Date", "Transaction type", "Number", "Due date", "Past due", "Currency", "Amount", "Open balance"],
  ];
  for (const group of report.groups) {
    for (const document of group.documents) {
      rows.push([
        group.partyName,
        formatAccountingDate(document.date),
        document.type,
        document.number ?? "",
        formatAccountingDate(document.dueDate),
        document.pastDue > 0 ? document.pastDue : "",
        document.currency,
        document.amount.toFixed(2),
        document.openBalance.toFixed(2),
      ]);
    }
    rows.push([
      `Total for ${group.partyName}`,
      "",
      "",
      "",
      "",
      "",
      company.baseCurrency,
      group.amount.toFixed(2),
      group.openBalance.toFixed(2),
    ]);
  }
  rows.push([
    "Total",
    "",
    "",
    "",
    "",
    "",
    company.baseCurrency,
    report.amount.toFixed(2),
    report.openBalance.toFixed(2),
  ]);

  return csvResponse(rows, `Open-Invoices-${isoDate(asOf)}.csv`);
}
