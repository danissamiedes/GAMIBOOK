import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { csvResponse } from "@/lib/reports/csv";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { unpaidBills } from "@/lib/reports/unpaid";

/** The unpaid bills report as a file, exactly as the screen reads it. */
export async function GET(request: Request) {
  const scope = await sectionScope("VENDORS");
  const url = new URL(request.url);
  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();
  const vendorId = url.searchParams.get("vendorId") || null;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const report = await unpaidBills({
    companyId: scope.companyId,
    asOf,
    baseCurrency: company.baseCurrency,
    vendorId,
  });

  const rows: unknown[][] = [
    [company.name],
    ["Unpaid Bills"],
    [`As at ${formatAccountingDate(asOf)}`],
    [`Totals in ${company.baseCurrency}`],
    [],
    ["Payee", "Date", "Transaction type", "Number", "Due date", "Past due", "Currency", "Amount", "Open balance"],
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

  return csvResponse(rows, `Unpaid-Bills-${isoDate(asOf)}.csv`);
}
