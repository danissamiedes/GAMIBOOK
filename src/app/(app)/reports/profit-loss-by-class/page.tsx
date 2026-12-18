import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { Fragment } from "react";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import {
  profitAndLossByClass,
  type ClassSeries,
} from "@/lib/reports/profit-loss-by-class";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { reportRange } from "@/lib/reports/report-range";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";
import { Amount } from "@/components/report-amount";
import { classDrill } from "@/lib/reports/drill";
import { columnsTree, totalLabel } from "@/lib/reports/tree";

export const metadata = { title: pageTitle("Profit & Loss by class") };

/**
 * One line across the classes, then the period total.
 *
 * Declared at module scope so it is not rebuilt on every render, and so the
 * three kinds of line — account, section total, summary — cannot drift apart
 * in how they lay out their columns.
 */
function Row({
  label,
  series,
  href,
  classHref,
  totalHref,
  bold,
  indent,
  currency,
  rule,
}: {
  label: string;
  series: ClassSeries;
  href?: string;
  /**
   * Where a class's figure leads: that class's share of these accounts over
   * the report's own dates. Unlike the monthly report, the period does not
   * change from column to column — the class does.
   */
  classHref?: (index: number) => string | null;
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
          {/* A class with nothing in it leads nowhere: an empty detail page is
              not an answer, it is a trip. */}
          <Amount
            value={amount}
            currency={currency}
            href={amount.isZero() ? null : (classHref?.(index) ?? null)}
          />
        </td>
      ))}
      <td className="whitespace-nowrap border-l border-slate-200 py-1.5 pl-6 text-right font-semibold tabular-nums dark:border-slate-700">
        <Amount value={series.total} currency={currency} href={totalHref} />
      </td>
    </tr>
  );
}

/**
 * Profit & Loss by class (SPEC §12.1 extension).
 *
 * The same report as Profit & Loss, one column per class with the period total
 * on the right — and the total is the ordinary P&L's, to the cent, because
 * everything coded to no class is counted under Unclassified rather than left
 * out. That column is the point: it is how you find what has not been coded
 * yet, and a report that hid it would tie to nothing.
 */
export default async function ProfitLossByClassPage({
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

  const report = await profitAndLossByClass({ companyId: scope.companyId, from, to });

  const query = `from=${isoDate(from)}&to=${isoDate(to)}`;
  const range = { from, to };

  /** The accounts behind a summary line, so it drills like any other figure. */
  const accountsIn = (...keys: (typeof report.sections)[number]["key"][]) =>
    report.sections
      .filter((section) => keys.includes(section.key))
      .flatMap((section) => section.rows.map((row) => row.accountId));

  const column = (index: number) => report.columns[index];
  const label = (index: number, what: string) => `${what} — ${column(index).label}`;

  const empty = report.sections.every((section) => section.rows.length === 0);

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
        {/* The parent's own line, then its sub-accounts, then the roll-up
            that adds them class by class. */}
        {columnsTree(section.rows).map(({ row, depth, total }) => {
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
              classHref={(index) =>
                classDrill(group, range, label(index, totalLabel(row)), column(index).classId)
              }
              totalHref={`/reports/transactions?accounts=${group.join(",")}&title=${encodeURIComponent(
                totalLabel(row),
              )}&${query}`}
              indent={1}
              currency={company.baseCurrency}
            />
          ) : (
            <Row
              key={row.accountId}
              label={`${row.code} ${row.name}`}
              series={row}
              href={`/reports/account/${row.accountId}?${query}`}
              classHref={(index) =>
                classDrill(
                  [row.accountId],
                  range,
                  label(index, `${row.code} ${row.name}`),
                  column(index).classId,
                )
              }
              totalHref={`/reports/account/${row.accountId}?${query}`}
              indent={depth === 1 ? 2 : 1}
              currency={company.baseCurrency}
            />
          );
        })}
        <Row
          label={`Total ${section.label.toLowerCase()}`}
          series={section}
          classHref={(index) =>
            classDrill(
              accountsIn(section.key),
              range,
              label(index, `Total ${section.label.toLowerCase()}`),
              column(index).classId,
            )
          }
          currency={company.baseCurrency}
          bold
        />
      </Fragment>
    );
  };

  /** A summary line — gross profit, net income — across the classes. */
  const summary = (
    rowLabel: string,
    series: ClassSeries,
    keys: (typeof report.sections)[number]["key"][],
  ) => (
    <Row
      label={rowLabel}
      series={series}
      classHref={(index) =>
        classDrill(accountsIn(...keys), range, label(index, rowLabel), column(index).classId)
      }
      currency={company.baseCurrency}
      bold
      rule
    />
  );

  return (
    <>
      <PageHeader
        title="Profit & Loss by class"
        description={`${company.name} · ${formatAccountingDate(from)} to ${formatAccountingDate(
          to,
        )} · accrual basis · ${company.baseCurrency}`}
      />

      <ReportControls periodKey={period.key} from={isoDate(from)} to={isoDate(to)} />

      {report.noClasses ? (
        <EmptyState title="No classes yet" action={{ href: "/classes", label: "Add a class" }}>
          A class says which part of the business a line belongs to — a branch, a
          property, a project. Add one and an optional Class column appears on
          invoices, bills, orders, receipts and journal entries; this report then
          puts a column against each class, with the total still tying to the
          ordinary Profit &amp; Loss.
        </EmptyState>
      ) : empty ? (
        <EmptyState title="Nothing posted in this period" />
      ) : (
        <Card>
          {/* Wide by nature: one column per class. Scrolls here rather than
              letting the page scroll sideways. */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th scope="col" className="sticky left-0 z-10 bg-white py-2 dark:bg-slate-950">
                    Account
                  </th>
                  {report.columns.map((item) => (
                    <th
                      key={item.classId ?? "unclassified"}
                      scope="col"
                      className="whitespace-nowrap py-2 pl-6 text-right"
                    >
                      {item.classId ? (
                        <Link className="underline decoration-dotted" href={`/classes/${item.classId}`}>
                          {item.label}
                        </Link>
                      ) : (
                        item.label
                      )}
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
                    statement is read in. */}
                {sectionBlock("INCOME")}
                {sectionBlock("COST_OF_SALES")}
                {summary("Gross profit", report.grossProfit, ["INCOME", "COST_OF_SALES"])}
                {sectionBlock("EXPENSES")}
                {summary("Operating income", report.operatingIncome, [
                  "INCOME",
                  "COST_OF_SALES",
                  "EXPENSES",
                ])}
                {sectionBlock("OTHER_INCOME")}
                {sectionBlock("OTHER_EXPENSE")}
                {summary("Net income", report.netIncome, [
                  "INCOME",
                  "COST_OF_SALES",
                  "EXPENSES",
                  "OTHER_INCOME",
                  "OTHER_EXPENSE",
                ])}
              </tbody>
            </table>
          </div>

          <p className="mt-4 text-xs text-slate-500">
            The Total column is the ordinary{" "}
            <Link className="underline" href={`/reports/profit-loss?${query}`}>
              Profit &amp; Loss
            </Link>{" "}
            for these dates, to the cent. Anything coded to no class is counted
            under Unclassified rather than left out.
          </p>
        </Card>
      )}
    </>
  );
}
