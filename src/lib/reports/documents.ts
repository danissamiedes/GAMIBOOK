import type { ScheduledReportKind, VendorKind } from "@prisma/client";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/currency";
import { formatAccountingDate, isoDate } from "@/lib/dates";
import type { Money } from "@/lib/money";
import type { AccountBalanceRow } from "./balances";
import { profitAndLoss } from "./profit-loss";
import { balanceSheet } from "./balance-sheet";
import { amountTree, totalLabel } from "./tree";
import { arAging, agingBucketLabels, bucketValues } from "@/lib/invoices/aging";
import { apAging, apBucketValues } from "@/lib/payables/aging";
import { renderReportPdf, type ReportPdfData } from "@/lib/pdf/report";
import { brandingFor } from "@/lib/pdf/render";

/**
 * A report as a document: the PDF a person downloads, and the two or three
 * figures worth saying out loud beside it.
 *
 * This exists because the same P&L is now rendered in three places — the
 * export button, a scheduled email, and whatever comes next — and a report
 * that disagrees with itself depending on how it was asked for is not a
 * report. The layout lives here once; the export routes and the scheduler
 * both ask for it rather than building their own.
 *
 * `headline` is what goes in the body of a scheduled email. A PDF attachment
 * nobody opens on a phone is a report nobody read, so the figures that answer
 * "do I need to do something about this" are written in the message itself.
 */

export type ReportDocument = {
  kind: ScheduledReportKind;
  title: string;
  subtitle: string;
  /** With its extension, ready to attach or to put in a disposition header. */
  filename: string;
  pdf: ReportPdfData;
  headline: { label: string; value: string }[];
};

/**
 * The dates a document is drawn for.
 *
 * `from` is ignored by the reports drawn at a single moment — a balance sheet
 * and an aging have no start — and `to` is that moment for them.
 */
export type ReportWindow = { from: Date; to: Date };

/** What else a document needs to know, beyond which dates it covers. */
export type ReportOptions = {
  companyId: string;
  window: ReportWindow;
  /**
   * A/P aging only: which side of payables to include. Null is both, which is
   * what a scheduled email sends. An export button passes the viewer's own
   * side, so a PDF never shows a consultant what the screen withheld.
   */
  vendorKind?: VendorKind | null;
};

export const REPORT_LABELS: Record<ScheduledReportKind, string> = {
  PROFIT_LOSS: "Profit & Loss",
  BALANCE_SHEET: "Balance Sheet",
  AR_AGING: "A/R Aging",
  AP_AGING: "A/P Aging",
};

/** The order they are listed and attached in: statements, then what is owed. */
export const REPORT_KINDS: ScheduledReportKind[] = [
  "PROFIT_LOSS",
  "BALANCE_SHEET",
  "AR_AGING",
  "AP_AGING",
];

async function companyFor(companyId: string) {
  return prisma.company.findFirstOrThrow({
    where: { id: companyId },
    select: { name: true, baseCurrency: true },
  });
}

async function profitLossDocument(
  companyId: string,
  window: ReportWindow,
): Promise<ReportDocument> {
  const [company, report] = await Promise.all([
    companyFor(companyId),
    profitAndLoss({ companyId, from: window.from, to: window.to }),
  ]);
  const amount = (value: Money) => formatMoney(value.toFixed(2), company.baseCurrency);

  const rows: string[][] = [];

  // Income, cost of sales, GROSS PROFIT, expenses, OPERATING INCOME, then
  // whatever is outside the trade — the order the statement is read in.
  const section = (key: (typeof report.sections)[number]["key"]) => {
    const found = report.sections.find((candidate) => candidate.key === key);
    if (!found || found.rows.length === 0) return;
    rows.push([found.label.toUpperCase(), "", ""]);
    for (const { row, depth, total } of amountTree(found.rows)) {
      rows.push(
        total
          ? ["", `   ${totalLabel(row)}`, amount(total)]
          : [`   ${row.code}`, depth === 1 ? `   ${row.name}` : row.name, amount(row.amount)],
      );
    }
    rows.push(["", `Total ${found.label.toLowerCase()}`, amount(found.total)]);
  };

  section("INCOME");
  section("COST_OF_SALES");
  rows.push(["", "Gross profit", amount(report.grossProfit)]);
  section("EXPENSES");
  rows.push(["", "Operating income", amount(report.operatingIncome)]);
  section("OTHER_INCOME");
  section("OTHER_EXPENSE");

  const subtitle = `${formatAccountingDate(window.from)} to ${formatAccountingDate(
    window.to,
  )} · accrual basis · ${company.baseCurrency}`;

  return {
    kind: "PROFIT_LOSS",
    title: REPORT_LABELS.PROFIT_LOSS,
    subtitle,
    filename: `ProfitAndLoss-${isoDate(window.from)}-to-${isoDate(window.to)}.pdf`,
    pdf: {
      title: REPORT_LABELS.PROFIT_LOSS,
      subtitle,
      columns: [
        { label: "Code", width: 60 },
        { label: "Account" },
        { label: "Amount", width: 110, align: "right" },
      ],
      rows,
      totalRow: ["", "Net income", amount(report.netIncome)],
    },
    headline: [
      { label: "Income", value: amount(report.income) },
      { label: "Gross profit", value: amount(report.grossProfit) },
      { label: "Net income", value: amount(report.netIncome) },
    ],
  };
}

async function balanceSheetDocument(
  companyId: string,
  window: ReportWindow,
): Promise<ReportDocument> {
  const asOf = window.to;
  const [company, report] = await Promise.all([
    companyFor(companyId),
    balanceSheet({ companyId, asOf }),
  ]);
  const amount = (value: { toFixed: (n: number) => string }) =>
    formatMoney(value.toFixed(2), company.baseCurrency);

  const rows: string[][] = [];

  // Sub-accounts under their parent, with the parent's roll-up printed after
  // them. Every group total is unchanged — it still adds the account lines.
  const addRows = (accountRows: AccountBalanceRow[]) => {
    for (const { row, depth, total } of amountTree(accountRows)) {
      rows.push(
        total
          ? ["", `   ${totalLabel(row)}`, amount(total)]
          : [`   ${row.code}`, depth === 1 ? `   ${row.name}` : row.name, amount(row.amount)],
      );
    }
  };

  const group = (
    label: string,
    g: { rows: AccountBalanceRow[]; total: { toFixed: (n: number) => string } },
  ) => {
    if (g.rows.length === 0) return;
    rows.push([label.toUpperCase(), "", ""]);
    addRows(g.rows);
    rows.push(["", `Total ${label.toLowerCase()}`, amount(g.total)]);
  };

  // Current assets, led by cash with a total of its own — the same shape as
  // the screen, so a printed copy answers the same question.
  if (report.assets.current.rows.length > 0) {
    rows.push(["CURRENT ASSETS", "", ""]);
    if (report.assets.current.cash.rows.length > 0) {
      rows.push(["", "Cash", ""]);
      addRows(report.assets.current.cash.rows);
      rows.push(["", "Total cash", amount(report.assets.current.cash.total)]);
    }
    if (report.assets.current.other.rows.length > 0) {
      // Named, so what follows the cash total is not read as more of it.
      if (report.assets.current.cash.rows.length > 0) rows.push(["", "Other current assets", ""]);
      addRows(report.assets.current.other.rows);
    }
    rows.push(["", "Total current assets", amount(report.assets.current.total)]);
  }
  group("Fixed assets", report.assets.fixed);
  rows.push(["", "TOTAL ASSETS", amount(report.assets.total)]);
  group("Current liabilities", report.liabilities.current);
  group("Long-term liabilities", report.liabilities.longTerm);
  rows.push(["", "Total liabilities", amount(report.liabilities.total)]);
  rows.push(["EQUITY", "", ""]);
  addRows(report.equity.accounts);
  rows.push(["", "Opening balance equity", amount(report.equity.openingBalanceEquity)]);
  rows.push(["", "Retained earnings", amount(report.equity.retainedEarnings)]);
  rows.push([
    "",
    `Net income since ${formatAccountingDate(report.fiscalYearStart)}`,
    amount(report.equity.netIncome),
  ]);
  rows.push(["", "Total equity", amount(report.equity.total)]);

  const subtitle = `As at ${formatAccountingDate(asOf)} · ${company.baseCurrency}`;

  return {
    kind: "BALANCE_SHEET",
    title: REPORT_LABELS.BALANCE_SHEET,
    subtitle,
    filename: `BalanceSheet-${isoDate(asOf)}.pdf`,
    pdf: {
      title: REPORT_LABELS.BALANCE_SHEET,
      subtitle,
      columns: [
        { label: "Code", width: 60 },
        { label: "Account" },
        { label: "Amount", width: 110, align: "right" },
      ],
      rows,
      totalRow: ["", "TOTAL LIABILITIES AND EQUITY", amount(report.liabilitiesAndEquity)],
      note: report.balanced
        ? "Assets equal liabilities and equity to the cent."
        : `OUT OF BALANCE by ${report.difference.toFixed(2)} — do not rely on this report.`,
    },
    headline: [
      { label: "Total assets", value: amount(report.assets.total) },
      { label: "Total liabilities", value: amount(report.liabilities.total) },
      { label: "Total equity", value: amount(report.equity.total) },
      // Said plainly, because a balance sheet that does not balance is the
      // one thing on it worth interrupting somebody's morning for.
      ...(report.balanced
        ? []
        : [{ label: "OUT OF BALANCE BY", value: amount(report.difference) }]),
    ],
  };
}

/** The two agings differ in a noun and nothing else, so they share a builder. */
function agingDocument(options: {
  kind: Extract<ScheduledReportKind, "AR_AGING" | "AP_AGING">;
  partyColumn: string;
  /** Appended to the subtitle when the report is a subset, e.g. "consultants only". */
  qualifier?: string;
  currency: string;
  asOf: Date;
  rows: { name: string; buckets: Money[]; total: Money }[];
  totals: { buckets: Money[]; total: Money };
  controlBalance: Money;
  tiesToLedger: boolean | null;
}): ReportDocument {
  const amount = (value: Money) => formatMoney(value.toFixed(2), options.currency);
  const title = REPORT_LABELS[options.kind];
  const subtitle = [
    `As at ${formatAccountingDate(options.asOf)}`,
    options.qualifier,
    options.currency,
  ]
    .filter(Boolean)
    .join(" · ");

  // Everything that is not in the Current bucket is money somebody should
  // have had by now, and that is the figure the email leads with.
  const overdue = options.totals.total.minus(options.totals.buckets[0]);

  return {
    kind: options.kind,
    title,
    subtitle,
    filename: `${options.kind === "AR_AGING" ? "AR" : "AP"}-Aging-${isoDate(options.asOf)}.pdf`,
    pdf: {
      title,
      subtitle,
      // Sideways: six columns of money and a name do not fit across A4 at a
      // size anybody would read.
      landscape: true,
      columns: [
        { label: options.partyColumn },
        ...agingBucketLabels().map((label) => ({
          label,
          width: 95,
          align: "right" as const,
        })),
        { label: "Total", width: 105, align: "right" as const },
      ],
      rows: options.rows.map((row) => [
        row.name,
        ...row.buckets.map(amount),
        amount(row.total),
      ]),
      totalRow: [
        "Total",
        ...options.totals.buckets.map(amount),
        amount(options.totals.total),
      ],
      // No note at all when the tie was not checked, rather than a
      // reassuring one: silence is honest, a false all-clear is not.
      note:
        options.tiesToLedger === null
          ? undefined
          : options.tiesToLedger
            ? `Ties to the control account at ${amount(options.controlBalance)}.`
            : `DOES NOT TIE to the control account at ${amount(
                options.controlBalance,
              )} — investigate before relying on this report.`,
    },
    headline: [
      { label: "Total outstanding", value: amount(options.totals.total) },
      { label: "Overdue", value: amount(overdue) },
      { label: "90+ days", value: amount(options.totals.buckets[4]) },
    ],
  };
}

export async function buildReportDocument(
  kind: ScheduledReportKind,
  options: ReportOptions,
): Promise<ReportDocument> {
  switch (kind) {
    case "PROFIT_LOSS":
      return profitLossDocument(options.companyId, options.window);
    case "BALANCE_SHEET":
      return balanceSheetDocument(options.companyId, options.window);
    case "AR_AGING": {
      const [company, report] = await Promise.all([
        companyFor(options.companyId),
        arAging({ companyId: options.companyId, asOf: options.window.to }),
      ]);
      return agingDocument({
        kind: "AR_AGING",
        partyColumn: "Customer",
        currency: company.baseCurrency,
        asOf: options.window.to,
        rows: report.rows.map((row) => ({
          name: row.customerName,
          buckets: bucketValues(row),
          total: row.total,
        })),
        totals: { buckets: bucketValues(report.totals), total: report.totals.total },
        controlBalance: report.controlBalance,
        tiesToLedger: report.tiesToLedger,
      });
    }
    case "AP_AGING": {
      // Both sides unless a caller narrows it: a scheduled email has no
      // viewer whose sections could narrow it, and the person who set it up
      // is an owner.
      const vendorKind = options.vendorKind ?? null;
      const [company, report] = await Promise.all([
        companyFor(options.companyId),
        apAging({ companyId: options.companyId, asOf: options.window.to, kind: vendorKind }),
      ]);
      return agingDocument({
        kind: "AP_AGING",
        partyColumn: "Vendor",
        qualifier:
          vendorKind === "CONSULTANT"
            ? "consultants only"
            : vendorKind === "REGULAR"
              ? "regular vendors only"
              : undefined,
        currency: company.baseCurrency,
        asOf: options.window.to,
        rows: report.rows.map((row) => ({
          name: row.vendorName,
          buckets: apBucketValues(row),
          total: row.total,
        })),
        totals: { buckets: apBucketValues(report.totals), total: report.totals.total },
        controlBalance: report.controlBalance,
        tiesToLedger: report.tiesToLedger,
      });
    }
  }
}

/** Rendered bytes, for an export route or an email attachment. */
export async function renderReportDocument(
  companyId: string,
  document: ReportDocument,
): Promise<Buffer> {
  return renderReportPdf(await brandingFor(companyId), document.pdf);
}
