import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { arAging, agingBucketLabels, bucketValues } from "@/lib/invoices/aging";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/** The A/R aging as a workbook, buckets and all. */
export async function GET(request: Request) {
  const scope = await sectionScope("SALES");
  const url = new URL(request.url);
  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();

  const [company, report] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    arAging({ companyId: scope.companyId, asOf }),
  ]);

  const rows: SheetRow[] = report.rows.map((row) => ({
    cells: [row.customerName, ...bucketValues(row).map(cellNumber), cellNumber(row.total)],
  }));
  rows.push({
    cells: ["Total", ...bucketValues(report.totals).map(cellNumber), cellNumber(report.totals.total)],
    style: "total",
  });
  rows.push({ cells: [] });
  rows.push({ cells: ["A/R control account", null, null, null, null, cellNumber(report.controlBalance)] });
  rows.push({
    cells: ["Ties to ledger", report.tiesToLedger ? "yes" : "NO — investigate"],
    style: "note",
  });

  return xlsxResponse(
    {
      name: "A-R Aging",
      title: company.name,
      subtitles: [
        "A/R Aging",
        `As at ${formatAccountingDate(asOf)}`,
        `Amounts in ${company.baseCurrency}`,
      ],
      columns: [
        { label: "Customer", kind: "text", width: 34 },
        ...agingBucketLabels().map((label) => ({ label, kind: "money" as const })),
        { label: "Total", kind: "money" as const },
      ],
      landscape: true,
      rows,
    },
    `AR-Aging-${isoDate(asOf)}.xlsx`,
  );
}
