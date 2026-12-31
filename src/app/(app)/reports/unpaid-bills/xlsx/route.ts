import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { unpaidBills } from "@/lib/reports/unpaid";
import { openDocumentSheet } from "@/lib/reports/unpaid-sheet";
import { xlsxResponse } from "@/lib/reports/xlsx";

/** The unpaid bills report as a workbook, grouped and subtotalled as on screen. */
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

  return xlsxResponse(
    openDocumentSheet({
      name: "Unpaid Bills",
      company: company.name,
      reportName: "Unpaid Bills",
      partyLabel: "Payee",
      asOf: formatAccountingDate(asOf),
      baseCurrency: company.baseCurrency,
      report,
    }),
    `Unpaid-Bills-${isoDate(asOf)}.xlsx`,
  );
}
