import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { cellNumber, xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";
import { columnsTree, totalLabel } from "@/lib/reports/tree";
import { brandingFor } from "@/lib/pdf/render";
import { renderReportPdf } from "@/lib/pdf/report";
import {
  profitAndLossByPeriod,
  type Grain,
  type ProfitAndLossByPeriod,
  type Series,
} from "@/lib/reports/profit-loss-by-period";
import {
  fiscalYearStart,
  formatAccountingDate,
  isoDate,
  parseAccountingDate,
  today,
} from "@/lib/dates";

/**
 * The columnar P&L as a workbook or a PDF (SPEC §12.1).
 *
 * Shared by the monthly and the daily report, which differ in nothing but how
 * wide a column is and what the file is called. Kept together with the screen's
 * statement order so an export cannot quietly disagree with the page it was
 * taken from — an export whose subtotals sit in a different place is worse
 * than no export, because it is the copy that gets sent on.
 */

const DAY_MS = 86_400_000;

/** The dates an export is drawn between, defaulting as its screen does. */
async function rangeFor(request: Request, grain: Grain) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);
  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });

  const to = parseAccountingDate(url.searchParams.get("to") ?? "") ?? today();
  const from =
    parseAccountingDate(url.searchParams.get("from") ?? "") ??
    // A year of day columns is not what somebody hand-typing this URL meant,
    // any more than a week of month columns is.
    (grain === "day"
      ? new Date(to.getTime() - 6 * DAY_MS)
      : fiscalYearStart(to, company.fiscalYearStartMonth));

  const report = await profitAndLossByPeriod({ companyId: scope.companyId, from, to, grain });
  return { scope, company, from, to, report };
}

const NAMES: Record<Grain, { title: string; file: string }> = {
  month: { title: "Profit & Loss by month", file: "ProfitAndLossByMonth" },
  day: { title: "Profit & Loss by day", file: "ProfitAndLossByDay" },
};

/** The statement in reading order, as rows, however they are then rendered. */
function statement(
  report: ProfitAndLossByPeriod,
  emit: {
    section: (label: string, rows: { label: string; code: string; indented: boolean; series: Series }[], total: Series) => void;
    summary: (label: string, series: Series) => void;
  },
) {
  const section = (key: (typeof report.sections)[number]["key"]) => {
    const found = report.sections.find((candidate) => candidate.key === key);
    if (!found || found.rows.length === 0) return;
    emit.section(
      found.label,
      columnsTree(found.rows).map(({ row, depth, total }) =>
        total
          ? { label: totalLabel(row), code: "", indented: false, series: total }
          : { label: row.name, code: row.code, indented: depth === 1, series: row },
      ),
      found,
    );
  };

  // Income, cost of sales, GROSS PROFIT, expenses, OPERATING INCOME, then
  // whatever is outside the trade — the order the statement is read in. A
  // gross profit printed after the expenses is not gross profit.
  section("INCOME");
  section("COST_OF_SALES");
  emit.summary("Gross profit", report.grossProfit);
  section("EXPENSES");
  emit.summary("Operating income", report.operatingIncome);
  section("OTHER_INCOME");
  section("OTHER_EXPENSE");
}

export async function profitLossColumnsXlsx(request: Request, grain: Grain): Promise<Response> {
  const { company, from, to, report } = await rangeFor(request, grain);
  const names = NAMES[grain];

  const rows: SheetRow[] = [];
  const line = (code: string, name: string, series: Series, indent: number, style?: SheetRow["style"]) =>
    rows.push({
      cells: [
        code,
        name,
        ...series.columns.map(cellNumber),
        cellNumber(series.total),
      ],
      indent,
      style,
    });

  statement(report, {
    section: (label, lines, total) => {
      rows.push({ cells: [null, label], style: "group" });
      for (const item of lines) {
        line(item.code, item.label, item.series, item.indented ? 2 : 1);
      }
      line("", `Total ${label}`, total, 1, "subtotal");
    },
    summary: (label, series) => line("", label, series, 0, "total"),
  });
  line("", "Net income", report.netIncome, 0, "total");

  if (report.columns.some((column) => !column.whole)) {
    rows.push({
      cells: [
        null,
        "A column covering part of a month says so in its heading; the columns still sum to the total.",
      ],
      style: "note",
    });
  }

  return xlsxResponse(
    {
      name: names.title,
      title: company.name,
      subtitles: [
        `${names.title} (accrual basis)`,
        `${formatAccountingDate(from)} to ${formatAccountingDate(to)}`,
        `Amounts in ${company.baseCurrency}`,
      ],
      columns: [
        { label: "Code", kind: "text", width: 10 },
        { label: "Account", kind: "text", width: 40 },
        ...report.columns.map((column) => ({ label: column.label, kind: "money" as const, width: 14 })),
        { label: "Total", kind: "money" as const },
      ],
      indentColumn: 2,
      landscape: true,
      rows,
    },
    `${names.file}-${isoDate(from)}-to-${isoDate(to)}.xlsx`,
  );
}

/**
 * Sideways, because the report is a column per period and a year of them does
 * not fit down an upright page. The figures are bare rather than carrying
 * "PHP" on every cell: thirteen columns of money only fit if they are numbers,
 * and the subtitle says the currency once for all of them — which is how a
 * columnar statement is set anyway.
 */
export async function profitLossColumnsPdf(request: Request, grain: Grain): Promise<Response> {
  const { scope, company, from, to, report } = await rangeFor(request, grain);
  const names = NAMES[grain];

  // Grouped so a negative reads as a negative rather than as a stray dash
  // somewhere in the number.
  const amount = (value: { toFixed: (places: number) => string }) => {
    const text = value.toFixed(2);
    const negative = text.startsWith("-");
    const grouped = (negative ? text.slice(1) : text).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return negative ? `(${grouped})` : grouped;
  };

  const series = (label: string, row: Series) => [
    label,
    ...row.columns.map(amount),
    amount(row.total),
  ];

  const rows: string[][] = [];
  const boldRows: number[] = [];
  const ruledRows: number[] = [];
  const blank = Array.from({ length: report.columns.length + 1 }, () => "");

  statement(report, {
    section: (label, lines, total) => {
      boldRows.push(rows.length);
      rows.push([label.toUpperCase(), ...blank]);
      for (const item of lines) {
        rows.push(
          series(
            item.code
              ? `${item.indented ? "      " : "   "}${item.code} ${item.label}`
              : `   ${item.label}`,
            item.series,
          ),
        );
      }
      boldRows.push(rows.length);
      rows.push(series(`Total ${label.toLowerCase()}`, total));
    },
    summary: (label, value) => {
      boldRows.push(rows.length);
      ruledRows.push(rows.length);
      rows.push(series(label, value));
    },
  });

  const bytes = await renderReportPdf(await brandingFor(scope.companyId), {
    title: names.title,
    subtitle: `${formatAccountingDate(from)} to ${formatAccountingDate(to)} · accrual basis · ${company.baseCurrency}`,
    landscape: true,
    columns: [
      // The only fixed column: the periods share what is left equally, so they
      // line up however many of them there are.
      { label: "Account", width: 150 },
      ...report.columns.map((column) => ({ label: column.label, align: "right" as const })),
      { label: "Total", align: "right" as const },
    ],
    rows,
    boldRows,
    ruledRows,
    totalRow: series("Net income", report.netIncome),
    note: report.columns.some((column) => !column.whole)
      ? "A column covering part of a month says so in its heading; the columns still sum to the total."
      : undefined,
  });

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${names.file}-${isoDate(from)}-to-${isoDate(to)}.pdf"`,
    },
  });
}
