import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { balanceSheet } from "@/lib/reports/balance-sheet";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { resolveAsOf } from "@/lib/reports/date-filter";
import { formatMoney } from "@/lib/currency";
import type { Money } from "@/lib/money";
import { Alert, Card, DataTable, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";
import { amountTree, totalLabel } from "@/lib/reports/tree";

export const metadata = { title: pageTitle("Balance Sheet") };

type GroupRow = {
  accountId: string;
  code: string;
  name: string;
  /** Sub-accounts are listed under their parent with a roll-up. */
  parentId: string | null;
  amount: Money;
};

/** The account lines of a block, each drilling through to its ledger. */
function AccountRows({
  rows,
  currency,
  hrefFor,
}: {
  rows: GroupRow[];
  currency: string;
  hrefFor: (accountId: string) => string;
}) {
  return (
    <>
      {amountTree(rows).map(({ row, depth, total }) =>
        total ? (
          /* The parent's own balance and its sub-accounts are above; this
             adds them up. The group total below still counts each account
             once. */
          <tr key={`${row.accountId}-total`} className="font-medium">
            <td className="py-1.5 pl-6">{totalLabel(row)}</td>
            <td className="py-1.5 text-right tabular-nums">
              {formatMoney(total.toFixed(2), currency)}
            </td>
          </tr>
        ) : (
          <tr key={row.accountId}>
            <td className={`py-1.5 ${depth === 1 ? "pl-12" : "pl-6"}`}>
              <Link className="underline decoration-dotted underline-offset-2" href={hrefFor(row.accountId)}>
                {row.code} {row.name}
              </Link>
            </td>
            <td className="py-1.5 text-right tabular-nums">
              {formatMoney(row.amount.toFixed(2), currency)}
            </td>
          </tr>
        ),
      )}
    </>
  );
}

/**
 * One labelled block of balance-sheet lines. Declared here, not in render.
 *
 * A block may lead with a sub-block of its own — cash inside current assets —
 * which is listed first, under its own heading, with its own total. The
 * question "how much money do we actually have" should be answered by reading
 * rather than by adding six bank accounts up in your head.
 */
function Group({
  label,
  rows,
  total,
  currency,
  hrefFor,
  lead,
  restLabel,
}: {
  label: string;
  rows: GroupRow[];
  total: Money;
  currency: string;
  hrefFor: (accountId: string) => string;
  lead?: { label: string; rows: GroupRow[]; total: Money };
  /** Names what follows the sub-block, so the rest is not read as more of it. */
  restLabel?: string;
}) {
  const leading = lead && lead.rows.length > 0 ? lead : undefined;
  if (rows.length === 0 && !leading) return null;
  const amount = (value: Money) => formatMoney(value.toFixed(2), currency);
  return (
    <>
      <tr>
        <td className="pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
          {label}
        </td>
        <td />
      </tr>
      {leading ? (
        <>
          <tr>
            <td className="pt-1 pb-0.5 pl-3 text-xs font-medium text-slate-500">
              {leading.label}
            </td>
            <td />
          </tr>
          <AccountRows rows={leading.rows} currency={currency} hrefFor={hrefFor} />
          <tr>
            <td className="py-1.5 pl-3 font-medium">Total {leading.label.toLowerCase()}</td>
            <td className="py-1.5 text-right font-medium tabular-nums">{amount(leading.total)}</td>
          </tr>
        </>
      ) : null}
      {leading && restLabel && rows.length > 0 ? (
        <tr>
          <td className="pt-2 pb-0.5 pl-3 text-xs font-medium text-slate-500">{restLabel}</td>
          <td />
        </tr>
      ) : null}
      <AccountRows rows={rows} currency={currency} hrefFor={hrefFor} />
      <tr className="border-b border-slate-100 dark:border-slate-800/60">
        <td className="py-1.5 font-medium">Total {label.toLowerCase()}</td>
        <td className="py-1.5 text-right font-medium tabular-nums">{amount(total)}</td>
      </tr>
    </>
  );
}

export default async function BalanceSheetPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string; asOf?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  const params = await searchParams;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  // A balance sheet is drawn at one moment, so a period means its last day:
  // "Last month" is the balance sheet as it stood at the end of last month.
  const period = resolveAsOf(params, today(), company.fiscalYearStartMonth);
  const asOf = period.asOf;
  const report = await balanceSheet({ companyId: scope.companyId, asOf });

  const drill = (accountId: string) =>
    `/reports/account/${accountId}?to=${isoDate(asOf)}`;

  const amount = (value: Money) => formatMoney(value.toFixed(2), company.baseCurrency);

  return (
    <>
      <PageHeader
        title="Balance Sheet"
        description={`${company.name} · as at ${formatAccountingDate(asOf)} · ${company.baseCurrency}`}
      />

      <ReportControls
        periodKey={period.key}
        from=""
        to={isoDate(asOf)}
        mode="asOf"
        csvHref={`/reports/balance-sheet/csv?asOf=${isoDate(asOf)}`}
        pdfHref={`/reports/balance-sheet/pdf?asOf=${isoDate(asOf)}`}
      />

      {!report.balanced ? (
        <Alert tone="error">
          <strong>This balance sheet does not balance.</strong> Assets{" "}
          {report.assets.total.toFixed(2)} against liabilities and equity{" "}
          {report.liabilitiesAndEquity.toFixed(2)} — a difference of{" "}
          {report.difference.toFixed(2)}. Something has written to the ledger outside the posting
          service. Do not rely on any report until this is resolved.
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 text-sm font-semibold">Assets</h2>
          <DataTable>
            <tbody>
              <Group
                label="Current assets"
                rows={report.assets.current.other.rows}
                total={report.assets.current.total}
                currency={company.baseCurrency}
                hrefFor={drill}
                lead={{
                  label: report.assets.current.cash.label,
                  rows: report.assets.current.cash.rows,
                  total: report.assets.current.cash.total,
                }}
                restLabel={report.assets.current.other.label}
              />
              <Group label="Fixed assets" rows={report.assets.fixed.rows} total={report.assets.fixed.total} currency={company.baseCurrency} hrefFor={drill} />
              <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-700">
                <td className="pt-2">Total assets</td>
                <td className="pt-2 text-right tabular-nums">{amount(report.assets.total)}</td>
              </tr>
            </tbody>
          </DataTable>
        </Card>

        <Card>
          <h2 className="mb-2 text-sm font-semibold">Liabilities and equity</h2>
          <DataTable>
            <tbody>
              <Group
                label="Current liabilities"
                rows={report.liabilities.current.rows}
                total={report.liabilities.current.total}
                currency={company.baseCurrency}
                hrefFor={drill}
              />
              <Group
                label="Long-term liabilities"
                rows={report.liabilities.longTerm.rows}
                total={report.liabilities.longTerm.total}
                currency={company.baseCurrency}
                hrefFor={drill}
              />
              <tr className="border-b border-slate-200 font-medium dark:border-slate-800">
                <td className="py-1.5">Total liabilities</td>
                <td className="py-1.5 text-right tabular-nums">{amount(report.liabilities.total)}</td>
              </tr>

              <tr>
                <td className="pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Equity
                </td>
                <td />
              </tr>
              <AccountRows
                rows={report.equity.accounts}
                currency={company.baseCurrency}
                hrefFor={drill}
              />
              <tr>
                <td className="py-1.5 pl-6">Opening balance equity</td>
                <td className="py-1.5 text-right tabular-nums">
                  {amount(report.equity.openingBalanceEquity)}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pl-6">
                  Retained earnings
                  <span className="block text-xs text-slate-500">
                    {report.equity.retainedEarningsPosted.isZero()
                      ? "Prior years' profit, computed from the ledger"
                      : `${report.equity.retainedEarningsPosted.toFixed(2)} posted + ${report.equity.priorYearEarnings.toFixed(
                          2,
                        )} prior years`}
                  </span>
                </td>
                <td className="py-1.5 text-right tabular-nums">{amount(report.equity.retainedEarnings)}</td>
              </tr>
              <tr>
                <td className="py-1.5 pl-6">
                  Net income
                  <span className="block text-xs text-slate-500">
                    since {formatAccountingDate(report.fiscalYearStart)}
                  </span>
                </td>
                <td className="py-1.5 text-right tabular-nums">{amount(report.equity.netIncome)}</td>
              </tr>
              <tr className="border-b border-slate-200 font-medium dark:border-slate-800">
                <td className="py-1.5">Total equity</td>
                <td className="py-1.5 text-right tabular-nums">{amount(report.equity.total)}</td>
              </tr>

              <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-700">
                <td className="pt-2">Total liabilities and equity</td>
                <td className="pt-2 text-right tabular-nums">{amount(report.liabilitiesAndEquity)}</td>
              </tr>
            </tbody>
          </DataTable>
        </Card>
      </div>

      {report.balanced ? (
        <p className="mt-4 text-xs text-slate-500">
          Assets equal liabilities and equity to the cent. Net income is measured from{" "}
          {formatAccountingDate(report.fiscalYearStart)}, the start of the fiscal year containing
          this date; everything earned before then sits in retained earnings.
        </p>
      ) : null}
    </>
  );
}
