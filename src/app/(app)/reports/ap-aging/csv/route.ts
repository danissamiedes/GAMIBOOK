import { prisma } from "@/lib/db";
import { apAgingAccess } from "@/lib/payables/aging-access";
import { apAging, apBucketValues } from "@/lib/payables/aging";
import { agingBucketLabels } from "@/lib/invoices/aging";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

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

  const rows: (string | number)[][] = [
    [company.name],
    ["A/P Aging"],
    [`As at ${formatAccountingDate(asOf)}`],
    [
      access.kind === "CONSULTANT"
        ? "Consultants only"
        : access.kind === "REGULAR"
          ? "Regular vendors only"
          : "All vendors",
    ],
    [`Amounts in ${company.baseCurrency}`],
    [],
    ["Vendor", "Kind", ...agingBucketLabels(), "Total"],
    ...report.rows.map((row) => [
      row.vendorName,
      row.kind,
      ...apBucketValues(row).map((value) => value.toFixed(2)),
      row.total.toFixed(2),
    ]),
    [
      "Total",
      "",
      ...apBucketValues(report.totals).map((value) => value.toFixed(2)),
      report.totals.total.toFixed(2),
    ],
    [],
    ["A/P control account", report.controlBalance.toFixed(2)],
    // A filtered view is a subset of the control account by design, so the
    // tie-out is not claimed either way for one.
    [
      "Ties to ledger",
      report.tiesToLedger === null
        ? "not checked — filtered to one kind"
        : report.tiesToLedger
          ? "yes"
          : "NO — investigate",
    ],
  ];

  return new Response(
    rows.map((row) => row.map((cell) => csvCell(String(cell))).join(",")).join("\r\n"),
    {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="AP-Aging-${isoDate(asOf)}.csv"`,
      },
    },
  );
}
