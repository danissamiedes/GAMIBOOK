import { prisma } from "@/lib/db";
import { apAgingAccess } from "@/lib/payables/aging-access";
import { apAging, apBucketValues } from "@/lib/payables/aging";
import { agingBucketLabels } from "@/lib/invoices/aging";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/** The A/P aging as a workbook, buckets and all. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  // The viewer's own sections decide which side they get, exactly as on the
  // page — an export is not a way around a section.
  const access = await apAgingAccess(url.searchParams.get("kind"));
  if (!access) return new Response("No access to payables aging.", { status: 403 });

  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();

  const [company, report] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: access.companyId },
      select: { name: true, baseCurrency: true },
    }),
    apAging({ companyId: access.companyId, asOf, kind: access.kind }),
  ]);

  const rows: SheetRow[] = report.rows.map((row) => ({
    cells: [
      row.vendorName,
      row.kind === "CONSULTANT" ? "Consultant" : "Vendor",
      ...apBucketValues(row).map(cellNumber),
      cellNumber(row.total),
    ],
  }));
  rows.push({
    cells: [
      "Total",
      null,
      ...apBucketValues(report.totals).map(cellNumber),
      cellNumber(report.totals.total),
    ],
    style: "total",
  });
  rows.push({ cells: [] });
  rows.push({ cells: ["A/P control account", null, null, null, null, null, cellNumber(report.controlBalance)] });
  rows.push({
    cells: [
      "Ties to ledger",
      report.tiesToLedger === null
        ? "not checked — filtered to one kind"
        : report.tiesToLedger
          ? "yes"
          : "NO — investigate",
    ],
    style: "note",
  });

  return xlsxResponse(
    {
      name: "A-P Aging",
      title: company.name,
      subtitles: [
        "A/P Aging",
        `As at ${formatAccountingDate(asOf)}`,
        access.kind === "CONSULTANT"
          ? "Consultants only"
          : access.kind === "REGULAR"
            ? "Regular vendors only"
            : "All vendors",
        `Amounts in ${company.baseCurrency}`,
      ],
      columns: [
        { label: "Vendor", kind: "text", width: 34 },
        { label: "Kind", kind: "text", width: 12 },
        ...agingBucketLabels().map((label) => ({ label, kind: "money" as const })),
        { label: "Total", kind: "money" as const },
      ],
      landscape: true,
      rows,
    },
    `AP-Aging-${isoDate(asOf)}.xlsx`,
  );
}
