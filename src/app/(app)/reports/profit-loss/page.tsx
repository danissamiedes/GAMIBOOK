import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { reportRange } from "@/lib/reports/report-range";
import { money, type Money } from "@/lib/money";
import { Card, DataTable, EmptyState, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";
import { Amount } from "@/components/report-amount";
import { accountDrill, drill } from "@/lib/reports/drill";
import { amountTree, totalLabel } from "@/lib/reports/tree";
import { Fragment } from "react";

export const metadata = { title: pageTitle("Profit & Loss") };

/** One P&L line. Declared here so it is not re-created on every render. */
function Row({
  label,
  amount,
  amountHref,
  priorAmount,
  priorHref,
  href,
  weight,
  indent,
  currency,
  compare,
  percent,
  rule,
}: {
  label: string;
  amount: Money;
  /** Where the figure leads: the lines it is made of, over this period. */
  amountHref?: string | null;
  priorAmount?: Money | null;
  priorHref?: string | null;
  /** Where the label leads, when the line is one account. */
  href?: string;
  weight?: "medium" | "semibold";
  /** 1 for an account line, 2 for a sub-account under one. */
  indent?: 1 | 2;
  currency: string;
  compare: boolean;
  percent: string;
  /** A rule above, for the lines that close one part of the statement. */
  rule?: boolean;
}) {
  return (
    <tr
      className={`${weight === "semibold" ? "font-semibold" : weight === "medium" ? "font-medium" : ""} ${
        rule ? "border-t-2 border-slate-300 dark:border-slate-700" : ""
      }`}
    >
      <td className={`py-1.5 ${indent === 2 ? "pl-12" : indent ? "pl-6" : ""}`}>
        {href ? (
          <Link className="underline decoration-dotted underline-offset-2" href={href}>
            {label}
          </Link>
        ) : (
          label
        )}
      </td>
      <td className="py-1.5 text-right tabular-nums">
        <Amount value={amount} currency={currency} href={amountHref} />
      </td>
      {compare ? (
        <td className="py-1.5 text-right tabular-nums text-slate-500">
          {priorAmount ? (
            <Amount value={priorAmount} currency={currency} href={priorHref} />
          ) : (
            ""
          )}
        </td>
      ) : null}
      <td className="py-1.5 text-right text-xs text-slate-500">{percent}</td>
    </tr>
  );
}

export default async function ProfitLossPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string; compare?: string }>;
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
  const compare = params.compare === "1";

  // The prior period of the same length, for the optional comparison column.
  const spanMs = to.getTime() - from.getTime();
  const priorTo = new Date(from.getTime() - 86_400_000);
  const priorFrom = new Date(priorTo.getTime() - spanMs);

  const [current, prior] = await Promise.all([
    profitAndLoss({ companyId: scope.companyId, from, to }),
    compare ? profitAndLoss({ companyId: scope.companyId, from: priorFrom, to: priorTo }) : null,
  ]);

  // ISO on both, and not the display format: parseAccountingDate at the other
  // end takes yyyy-mm-dd only, so an mm/dd/yyyy `from` parsed as null and the
  // export silently fell back to the fiscal year start — a CSV covering a
  // different period than the screen it was downloaded from.
  const query = `from=${isoDate(from)}&to=${isoDate(to)}`;
  /** This period, and the comparison column's period beside it. */
  const range = { from, to };
  const priorRange = { from: priorFrom, to: priorTo };

  /** The accounts behind a summary line, so it drills like any other figure. */
  const accountsIn = (
    report: typeof current | null,
    ...keys: (typeof current.sections)[number]["key"][]
  ) =>
    (report?.sections ?? [])
      .filter((section) => keys.includes(section.key))
      .flatMap((section) => section.rows.map((row) => row.accountId));

  const priorFor = (accountId: string): Money =>
    prior?.sections.flatMap((section) => section.rows).find((row) => row.accountId === accountId)
      ?.amount ?? money(0);

  /**
   * The prior-period figure for a parent and its sub-accounts together.
   *
   * Built from this period's rows, like the rest of the comparison column: an
   * account that was posted to only in the prior period has no line here at
   * all, so there is nothing to roll it up into.
   */
  const priorRollUp = (rows: { accountId: string; parentId: string | null }[], parentId: string) =>
    rows
      .filter((row) => row.parentId === parentId)
      .reduce<Money>((total, row) => total.plus(priorFor(row.accountId)), priorFor(parentId));

  const percentOfIncome = (amount: Money) =>
    current.income.isZero() ? "" : `${amount.dividedBy(current.income).times(100).toFixed(1)}%`;

  /**
   * One section of the statement, or nothing when it has no rows.
   *
   * Lifted out of the table so the sections can be laid out in the order a
   * P&L is read — gross profit directly under cost of sales, operating income
   * under expenses — rather than being mapped in a block with every subtotal
   * swept to the bottom.
   */
  const sectionBlock = (key: (typeof current.sections)[number]["key"]) => {
    const section = current.sections.find((candidate) => candidate.key === key);
    if (!section || section.rows.length === 0) return null;
    return (
      <Fragment key={section.key}>
        <tr className="border-t border-slate-100 dark:border-slate-800/60">
          <td className="pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            {section.label}
          </td>
          <td colSpan={compare ? 3 : 2} />
        </tr>
        {/* A parent keeps its own line, its sub-accounts follow indented, and
            the roll-up closes the group — so neither number has to be worked
            out by hand. */}
        {amountTree(section.rows).map(({ row, depth, total }) => {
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
              amount={total}
              amountHref={drill(group, range, totalLabel(row))}
              priorAmount={priorRollUp(section.rows, row.accountId)}
              priorHref={drill(group, priorRange, totalLabel(row))}
              indent={1}
              weight="medium"
              currency={company.baseCurrency}
              compare={compare}
              percent={percentOfIncome(total)}
            />
          ) : (
            <Row
              key={row.accountId}
              label={`${row.code} ${row.name}`}
              amount={row.amount}
              amountHref={accountDrill(row.accountId, range)}
              priorAmount={priorFor(row.accountId)}
              priorHref={accountDrill(row.accountId, priorRange)}
              href={accountDrill(row.accountId, range)}
              indent={depth === 1 ? 2 : 1}
              currency={company.baseCurrency}
              compare={compare}
              percent={percentOfIncome(row.amount)}
            />
          );
        })}
        <tr className="border-b border-slate-100 dark:border-slate-800/60">
          <td className="py-1.5 font-medium">Total {section.label.toLowerCase()}</td>
          <td className="py-1.5 text-right font-medium tabular-nums">
            <Amount
              value={section.total}
              currency={company.baseCurrency}
              href={drill(
                accountsIn(current, section.key),
                range,
                `Total ${section.label.toLowerCase()}`,
              )}
            />
          </td>
          {compare ? (
            <td className="py-1.5 text-right tabular-nums text-slate-500">
              {/* The prior column's own accounts, not this period's: an
                  account posted to only last year still belongs in its
                  total, and the figure beside the link says so. */}
              <Amount
                value={prior?.sections.find((s) => s.key === section.key)?.total ?? money(0)}
                currency={company.baseCurrency}
                href={drill(
                  accountsIn(prior, section.key),
                  priorRange,
                  `Total ${section.label.toLowerCase()}`,
                )}
              />
            </td>
          ) : null}
          <td />
        </tr>
      </Fragment>
    );
  };

  return (
    <>
      <PageHeader
        title="Profit & Loss"
        description={`${company.name} · ${formatAccountingDate(from)} to ${formatAccountingDate(
          to,
        )} · accrual basis · ${company.baseCurrency}`}
      />

      <ReportControls
        periodKey={period.key}
        from={isoDate(from)}
        to={isoDate(to)}
        excelHref={`/reports/profit-loss/xlsx?${query}`}
        pdfHref={`/reports/profit-loss/pdf?${query}`}
      >
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" name="compare" value="1" defaultChecked={compare} />
          Compare with prior period
        </label>
      </ReportControls>

      {current.sections.every((section) => section.rows.length === 0) ? (
        <EmptyState title="Nothing posted in this period" />
      ) : (
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Account</th>
                <th className="py-2 text-right">
                  {formatAccountingDate(from)} – {formatAccountingDate(to)}
                </th>
                {compare ? (
                  <th className="py-2 text-right">
                    {formatAccountingDate(priorFrom)} – {formatAccountingDate(priorTo)}
                  </th>
                ) : null}
                <th className="py-2 text-right">% of income</th>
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
                amount={current.grossProfit}
                amountHref={drill(accountsIn(current, "INCOME", "COST_OF_SALES"), range, "Gross profit")}
                priorAmount={prior?.grossProfit}
                priorHref={drill(accountsIn(prior, "INCOME", "COST_OF_SALES"), priorRange, "Gross profit")}
                weight="semibold"
                rule
                currency={company.baseCurrency}
                compare={compare}
                percent={percentOfIncome(current.grossProfit)}
              />
              {sectionBlock("EXPENSES")}
              <Row
                label="Operating income"
                amount={current.operatingIncome}
                amountHref={drill(accountsIn(current, "INCOME", "COST_OF_SALES", "EXPENSES"), range, "Operating income")}
                priorAmount={prior?.operatingIncome}
                priorHref={drill(accountsIn(prior, "INCOME", "COST_OF_SALES", "EXPENSES"), priorRange, "Operating income")}
                weight="semibold"
                rule
                currency={company.baseCurrency}
                compare={compare}
                percent={percentOfIncome(current.operatingIncome)}
              />
              {sectionBlock("OTHER_INCOME")}
              {sectionBlock("OTHER_EXPENSE")}
              <Row
                label="Net income"
                amount={current.netIncome}
                amountHref={drill(accountsIn(current, "INCOME", "COST_OF_SALES", "EXPENSES", "OTHER_INCOME", "OTHER_EXPENSE"), range, "Net income")}
                priorAmount={prior?.netIncome}
                priorHref={drill(accountsIn(prior, "INCOME", "COST_OF_SALES", "EXPENSES", "OTHER_INCOME", "OTHER_EXPENSE"), priorRange, "Net income")}
                weight="semibold"
                rule
                currency={company.baseCurrency}
                compare={compare}
                percent={percentOfIncome(current.netIncome)}
              />
            </tbody>
          </DataTable>
        </Card>
      )}
    </>
  );
}
