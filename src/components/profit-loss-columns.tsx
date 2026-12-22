import Link from "next/link";
import { Fragment } from "react";
import { Card } from "@/components/ui";
import { Amount } from "@/components/report-amount";
import { accountDrill, drill } from "@/lib/reports/drill";
import { columnsTree, totalLabel } from "@/lib/reports/tree";
import type { ProfitAndLossByPeriod, Series } from "@/lib/reports/profit-loss-by-period";

/**
 * The P&L laid out in columns (SPEC §12.1).
 *
 * One table, two reports: by month and by day. They differ in nothing but how
 * wide a column is, and the moment they are two pieces of code they start to
 * differ in more — a drill-down fixed on one, a subtotal ordered differently on
 * the other. The statement order in particular is not a detail to re-type:
 * income, cost of sales, GROSS PROFIT, expenses, OPERATING INCOME, then what
 * is outside the trade. A gross profit printed after the expenses is not gross
 * profit.
 *
 * Wide by nature, so it scrolls inside its card with the account column pinned
 * — a figure whose row you cannot see is not a figure.
 */

/** One line across the columns, then the period total. */
function Row({
  label,
  series,
  href,
  columnHref,
  totalHref,
  bold,
  indent,
  currency,
  rule,
}: {
  label: string;
  series: Series;
  href?: string;
  /**
   * Where one column's figure leads. Each column is its own period, so the
   * link carries that column's dates rather than the report's — a figure that
   * lands on the whole year is not a drill-down.
   */
  columnHref?: (index: number) => string | null;
  totalHref?: string | null;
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
      {series.columns.map((amount, index) => (
        <td key={index} className="whitespace-nowrap py-1.5 pl-6 text-right tabular-nums">
          {/* A column with nothing in it leads nowhere: an empty detail page
              is not an answer, it is a trip. */}
          <Amount
            value={amount}
            currency={currency}
            href={amount.isZero() ? null : (columnHref?.(index) ?? null)}
          />
        </td>
      ))}
      <td className="whitespace-nowrap border-l border-slate-200 py-1.5 pl-6 text-right font-semibold tabular-nums dark:border-slate-700">
        <Amount value={series.total} currency={currency} href={totalHref} />
      </td>
    </tr>
  );
}

export function ProfitLossColumns({
  report,
  currency,
}: {
  report: ProfitAndLossByPeriod;
  currency: string;
}) {
  const range = { from: report.from, to: report.to };
  /** The dates of one column, which is the period that column's figure is for. */
  const column = (index: number) => ({
    from: report.columns[index].from,
    to: report.columns[index].to,
  });

  /** The accounts behind a summary line, so it drills like any other figure. */
  const accountsIn = (...keys: (typeof report.sections)[number]["key"][]) =>
    report.sections
      .filter((section) => keys.includes(section.key))
      .flatMap((section) => section.rows.map((row) => row.accountId));

  /** One section of the statement, or nothing when it has no rows. */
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
          <td colSpan={report.columns.length + 1} />
        </tr>
        {/* The parent's own line, then its sub-accounts, then the roll-up that
            adds them column by column. */}
        {columnsTree(section.rows).map(({ row, depth, total }) => {
          // A roll-up is the parent and its children together, and so is the
          // list of lines behind it.
          const group = total
            ? [
                row.accountId,
                ...section.rows
                  .filter((child) => child.parentId === row.accountId)
                  .map((child) => child.accountId),
              ]
            : [];
          return total ? (
            <Row
              key={`${row.accountId}-total`}
              label={totalLabel(row)}
              series={total}
              columnHref={(index) => drill(group, column(index), totalLabel(row))}
              totalHref={drill(group, range, totalLabel(row))}
              indent={1}
              currency={currency}
            />
          ) : (
            <Row
              key={row.accountId}
              label={`${row.code} ${row.name}`}
              series={row}
              href={accountDrill(row.accountId, range)}
              columnHref={(index) => accountDrill(row.accountId, column(index))}
              totalHref={accountDrill(row.accountId, range)}
              indent={depth === 1 ? 2 : 1}
              currency={currency}
            />
          );
        })}
        <Row
          label={`Total ${section.label.toLowerCase()}`}
          series={section}
          columnHref={(index) =>
            drill(accountsIn(section.key), column(index), `Total ${section.label.toLowerCase()}`)
          }
          totalHref={drill(accountsIn(section.key), range, `Total ${section.label.toLowerCase()}`)}
          currency={currency}
          bold
        />
      </Fragment>
    );
  };

  /** A summary line: gross profit, operating income, net income. */
  const summary = (label: string, series: Series, ...keys: (typeof report.sections)[number]["key"][]) => (
    <Row
      label={label}
      series={series}
      columnHref={(index) => drill(accountsIn(...keys), column(index), label)}
      totalHref={drill(accountsIn(...keys), range, label)}
      currency={currency}
      bold
      rule
    />
  );

  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
              <th scope="col" className="sticky left-0 z-10 bg-white py-2 dark:bg-slate-950">
                Account
              </th>
              {report.columns.map((item) => (
                <th
                  key={item.from.toISOString()}
                  scope="col"
                  className="whitespace-nowrap py-2 pl-6 text-right"
                >
                  {item.label}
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
            {sectionBlock("INCOME")}
            {sectionBlock("COST_OF_SALES")}
            {summary("Gross profit", report.grossProfit, "INCOME", "COST_OF_SALES")}
            {sectionBlock("EXPENSES")}
            {summary(
              "Operating income",
              report.operatingIncome,
              "INCOME",
              "COST_OF_SALES",
              "EXPENSES",
            )}
            {sectionBlock("OTHER_INCOME")}
            {sectionBlock("OTHER_EXPENSE")}
            {summary(
              "Net income",
              report.netIncome,
              "INCOME",
              "COST_OF_SALES",
              "EXPENSES",
              "OTHER_INCOME",
              "OTHER_EXPENSE",
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
