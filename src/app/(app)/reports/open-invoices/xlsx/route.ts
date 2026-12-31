import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { openInvoices } from "@/lib/reports/unpaid";
import { openDocumentSheet } from "@/lib/reports/unpaid-sheet";
import { xlsxResponse } from "@/lib/reports/xlsx";

/** The open invoices report as a workbook, grouped and subtotalled as on screen. */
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

  return xlsxResponse(
    openDocumentSheet({
      name: "Open Invoices",
      company: company.name,
      reportName: "Open Invoices",
      partyLabel: "Customer",
      asOf: formatAccountingDate(asOf),
      baseCurrency: company.baseCurrency,
      report,
    }),
    `Open-Invoices-${isoDate(asOf)}.xlsx`,
  );
}
