import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import {
  profitAndLossByMonth,
  type Series,
} from "@/lib/reports/profit-loss-by-month";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { reportRange } from "@/lib/reports/report-range";
import { formatMoney } from "@/lib/currency";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";
import { seriesTree, totalLabel } from "@/lib/reports/tree";
import { Fragment } from "react";

export const metadata = { title: pageTitle("Profit & Loss by month") };

/**
 * One line across the months, then the period total.
 *
 * Declared at module scope so it is not rebuilt on every render, and so the
 * three kinds of line — account, section total, summary — cannot drift apart
 * in how they lay out their columns.
 */
function Row({
  label,
  series,
  href,
  bold,
  indent,
  currency,
  rule,
}: {
  label: string;
  series: Series;
  href?: string;
  bold?: boolean;
  /** 1 for an account line, 2 for a sub-account under one. */
  indent?: 1 | 2;
  currency: string;
  rule?: boolean;
}) {
  return (
    <tr
      className={`${bold ? "font-semibold" : ""} ${
        rule ? "border-t border-slate-200 dark:border-slate-700" : ""
      }`}
    >
      <th
        scope="row"
        className={`sticky left-0 z-10 bg-white py-1.5 text-left font-normal dark:bg-slate-950 ${
          indent === 2 ? "pl-12" : indent ? "pl-6" : ""
        } ${bold ? "font-semibold" : ""}`}
      >
        {href ? (
          <Link className="underline decoration-dotted underline-offset-2" href={href}>
            {label}
          </Link>
        ) : (
          label
        )}
      </th>
      {series.months.map((amount, index) => (
        <td key={index} className="whitespace-nowrap py-1.5 pl-6 text-right tabular-nums">
          {formatMoney(amount.toFixed(2), currency)}
        </td>
      ))}
      <td className="whitespace-nowrap border-l border-slate-200 py-1.5 pl-6 text-right font-semibold tabular-nums dark:border-slate-700">
        {formatMoney(series.total.toFixed(2), currency)}
      </td>
    </tr>
  );
}

/**
 * Profit & Loss by month (SPEC §12.1).
 *
 * The same report as Profit & Loss, one column per month with the period total
 * on the right. Twelve columns do not fit a phone and will not be made to, so
 * the table scrolls sideways inside its card with the account column pinned —
 * a figure whose row you cannot see is not a figure.
 */
export default async function ProfitLossMonthlyPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  const params = await searchParams;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const period = await reportRange(
    scope.companyId,
    params,
    today(),
    company.fiscalYearStartMonth,
  );
  const { from, to } = period;

  const report = await profitAndLossByMonth({ companyId: scope.companyId, from, to });

  const query = `from=${isoDate(from)}&to=${isoDate(to)}`;
  const drill = (accountId: string) => `/reports/account/${accountId}?${query}`;

  const empty = report.sections.every((section) => section.rows.length === 0);

  /**
   * One section of the statement, or nothing when it has no rows.
   *
   * Lifted out of the table so the sections can be laid out in the order a
   * P&L is read — gross profit directly under cost of sales, operating income
   * under expenses — rather than being mapped in a block with every subtotal
   * swept to the bottom.
   */
  const sectionBlock = (key: (typeof report.sections)[number]["key"]) => {
    const section = report.sections.find((candidate) => candidate.key === key);
    if (!section || section.rows.length === 0) return null;
    return (
      <Fragment key={section.key}>
        <tr className="border-t border-slate-100 dark:border-slate-800/60">
          <th
            scope="colgroup"
            className="sticky left-0 z-10 bg-white pb-1 pt-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-950"
          >
            {section.label}
          </th>
          <td colSpan={report.months.length + 1} />
        </tr>
        {/* The parent's own line, then its sub-accounts, then the roll-up
            that adds them month by month. */}
        {seriesTree(section.rows).map(({ row, depth, total }) =>
          total ? (
            <Row
              key={`${row.accountId}-total`}
              label={totalLabel(row)}
              series={total}
              indent={1}
              currency={company.baseCurrency}
            />
          ) : (
            <Row
              key={row.accountId}
              label={`${row.code} ${row.name}`}
              series={row}
              href={drill(row.accountId)}
              indent={depth === 1 ? 2 : 1}
              currency={company.baseCurrency}
            />
          ),
        )}
        <Row
          label={`Total ${section.label.toLowerCase()}`}
          series={section}
          currency={company.baseCurrency}
          bold
        />
      </Fragment>
    );
  };

  return (
    <>
      <PageHeader
        title="Profit & Loss by month"
        description={`${company.name} · ${formatAccountingDate(from)} to ${formatAccountingDate(
          to,
        )} · accrual basis · ${company.baseCurrency}`}
      />

      <ReportControls
        periodKey={period.key}
        from={isoDate(from)}
        to={isoDate(to)}
        csvHref={`/reports/profit-loss-monthly/csv?${query}`}
        pdfHref={`/reports/profit-loss-monthly/pdf?${query}`}
      />

      {empty ? (
        <EmptyState title="Nothing posted in this period" />
      ) : (
        <Card>
          {/* Wide by nature: one column per month. Scrolls here rather than
              letting the page scroll sideways. */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th scope="col" className="sticky left-0 z-10 bg-white py-2 dark:bg-slate-950">
                    Account
                  </th>
                  {report.months.map((month) => (
                    <th
                      key={month.from.toISOString()}
                      scope="col"
                      className="whitespace-nowrap py-2 pl-6 text-right"
                    >
                      {month.label}
                    </th>
                  ))}
                  <th
                    scope="col"
                    className="whitespace-nowrap border-l border-slate-200 py-2 pl-6 text-right dark:border-slate-700"
                  >
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {/* Income, cost of sales, GROSS PROFIT, expenses, OPERATING
                    INCOME, then whatever is outside the trade — the order the
                    statement is read in. A gross profit printed after the
                    expenses is not gross profit. */}
                {sectionBlock("INCOME")}
                {sectionBlock("COST_OF_SALES")}
                <Row
                  label="Gross profit"
                  series={report.grossProfit}
                  currency={company.baseCurrency}
                  bold
                  rule
                />
                {sectionBlock("EXPENSES")}
                <Row
                  label="Operating income"
                  series={report.operatingIncome}
                  currency={company.baseCurrency}
                  bold
                  rule
                />
                {sectionBlock("OTHER_INCOME")}
                {sectionBlock("OTHER_EXPENSE")}
                <Row
                  label="Net income"
                  series={report.netIncome}
                  currency={company.baseCurrency}
                  bold
                  rule
                />
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
