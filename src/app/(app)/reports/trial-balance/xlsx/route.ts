import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { trialBalance } from "@/lib/ledger/reports";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { totalLabel, typedSidesTree } from "@/lib/reports/tree";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/** The trial balance as a workbook — debits and credits as real numbers. */
export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);

  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();
  const from = parseAccountingDate(url.searchParams.get("from") ?? "");
  const includeZeroRows = url.searchParams.get("zero") === "1";

  const [company, report] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    trialBalance({ companyId: scope.companyId, asOf, from, includeZeroRows }),
  ]);

  // A zero side is left empty rather than written as 0.00: a trial balance is
  // read by which column a figure is in.
  const side = (value: { isZero(): boolean; toFixed(n: number): string }) =>
    value.isZero() ? null : cellNumber(value);

  const rows: SheetRow[] = typedSidesTree(report.rows).map(({ row, depth, total }) =>
    total
      ? {
          cells: [null, totalLabel(row), row.type, side(total.debit), side(total.credit)],
          indent: depth,
        }
      : {
          cells: [row.code, row.name, row.type, side(row.debit), side(row.credit)],
          indent: depth,
        },
  );
  rows.push({
    cells: [null, "Total", null, cellNumber(report.totalDebit), cellNumber(report.totalCredit)],
    style: "total",
  });

  return xlsxResponse(
    {
      name: "Trial Balance",
      title: company.name,
      subtitles: [
        "Trial Balance",
        from
          ? `${formatAccountingDate(from)} to ${formatAccountingDate(asOf)}`
          : `As at ${formatAccountingDate(asOf)}`,
        `Amounts in ${company.baseCurrency}`,
      ],
      columns: [
        { label: "Code", kind: "text", width: 10 },
        { label: "Account", kind: "text", width: 40 },
        { label: "Type", kind: "text", width: 14 },
        { label: "Debit", kind: "money" },
        { label: "Credit", kind: "money" },
      ],
      indentColumn: 2,
      rows,
    },
    `TrialBalance-${isoDate(asOf)}.xlsx`,
  );
}
