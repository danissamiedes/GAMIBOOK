import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { sourceLabel } from "@/lib/reports/general-ledger";
import {
  DETAIL_LINE_CAP,
  parseAccountIds,
  transactionDetail,
} from "@/lib/reports/transaction-detail";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { openEndedRange } from "@/lib/reports/report-range";
import { formatMoney } from "@/lib/currency";
import type { Money } from "@/lib/money";
import { Alert, Card, DataTable, EmptyState, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";

export const metadata = { title: pageTitle("Transaction detail") };

/**
 * The lines behind a total (SPEC §12).
 *
 * `/reports/account/[id]` is where one account's figure leads. This is where
 * everything else on a statement leads — a section total, a sub-account
 * roll-up, gross profit — because those are made of several accounts and a
 * person who clicks a total wants the postings behind that total, in the
 * period it was struck for, not a tour of the chart of accounts.
 *
 * The account set and the period both travel in the URL, so the page is
 * shareable and the period controls can be re-run without losing what is
 * being looked at.
 */
export default async function TransactionDetailPage({
  searchParams,
}: {
  searchParams: Promise<{
    accounts?: string;
    title?: string;
    /** One class id, or "none" for the lines carrying none (SPEC §12.1 ext). */
    class?: string;
    period?: string;
    from?: string;
    to?: string;
  }>;
}) {
  const scope = await sectionScope("REPORTS");
  const query = await searchParams;

  const requested = parseAccountIds(query.accounts);
  if (requested.length === 0) notFound();

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  // Drilled into from a balance sheet, there is no `from` at all: the figure
  // is everything posted up to a date, and so is this.
  const period = openEndedRange(query, today(), company.fiscalYearStartMonth);
  const { from, to } = period;

  // Drilled in from the P&L by class, the figure is one class's share of
  // these accounts, so the lines behind it are that class's lines.
  const classFilter = query.class?.trim() || null;
  const detail = await transactionDetail({
    companyId: scope.companyId,
    accountIds: requested,
    from,
    to,
    classId: classFilter === "none" ? "none" : classFilter,
  });
  // Every id was from another company, or none of them exists. Nothing to show
  // and nothing to say about accounts this user may not read.
  if (detail.groups.length === 0) notFound();

  const amount = (value: Money) => formatMoney(value.toFixed(2), company.baseCurrency);
  const heading = query.title?.slice(0, 80) || "Transaction detail";
  const span = from
    ? `${formatAccountingDate(from)} to ${formatAccountingDate(to)}`
    : `up to ${formatAccountingDate(to)}`;
  const carried = detail.groups.map((group) => group.accountId).join(",");

  return (
    <>
      <PageHeader
        title={heading}
        description={`${company.name} · ${span} · ${detail.groups.length} ${
          detail.groups.length === 1 ? "account" : "accounts"
        } · ${company.baseCurrency}`}
      />

      <ReportControls
        periodKey={period.key}
        from={from ? isoDate(from) : ""}
        to={isoDate(to)}
      >
        {/* The account set rides along, so changing the period re-asks the
            same question of a different period rather than losing it. */}
        <input type="hidden" name="accounts" value={carried} />
        {query.title ? <input type="hidden" name="title" value={heading} /> : null}
        {/* The class rides along too, or changing the period quietly widens
            the figure to every class. */}
        {classFilter ? <input type="hidden" name="class" value={classFilter} /> : null}
      </ReportControls>

      {detail.truncated ? (
        <Alert tone="warning">
          Showing the first {DETAIL_LINE_CAP.toLocaleString()} of{" "}
          {detail.lineCount.toLocaleString()} lines. The totals below are for all of them —
          narrow the period to read the rest.
        </Alert>
      ) : null}

      {detail.lineCount === 0 ? (
        <EmptyState title="Nothing posted to these accounts in the period" />
      ) : (
        <Card>
          {detail.groups.map((group) => (
            <section key={group.accountId} className="mb-6 last:mb-0">
              <h2 className="mb-1 text-sm font-semibold">
                <Link
                  className="underline decoration-dotted underline-offset-2"
                  href={`/reports/account/${group.accountId}?to=${isoDate(to)}${
                    from ? `&from=${isoDate(from)}` : ""
                  }`}
                >
                  {group.code} {group.name}
                </Link>
              </h2>
              {group.rows.length === 0 ? (
                <p className="py-1.5 text-sm text-slate-500 dark:text-slate-400">
                  {group.debit.isZero() && group.credit.isZero()
                    ? "Nothing posted in the period."
                    : "Its lines fell outside the cap above."}
                </p>
              ) : (
                <DataTable>
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                      <th className="py-2">Date</th>
                      <th className="py-2">Entry</th>
                      <th className="py-2">Source</th>
                      <th className="py-2">Reference</th>
                      <th className="py-2">Description</th>
                      <th className="py-2">Party</th>
                      <th className="py-2 text-right">Debit</th>
                      <th className="py-2 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => {
                      // The line's own document, where it has one: an
                      // expense's reference, an invoice's number. Clicking it
                      // opens that document, which is where a figure that
                      // looks wrong gets put right.
                      const href = row.href;
                      return (
                        <tr
                          key={row.lineId}
                          className="border-b border-slate-100 dark:border-slate-800/60"
                        >
                          <td className="py-1.5 whitespace-nowrap">
                            {formatAccountingDate(row.date)}
                          </td>
                          <td className="py-1.5 font-mono text-xs">
                            <Link className="underline" href={`/journal/${row.entryId}`}>
                              {row.entryNumber}
                            </Link>
                          </td>
                          <td className="py-1.5 text-xs text-slate-500">
                            {href ? (
                              <Link className="underline" href={href}>
                                {sourceLabel(row.sourceType)}
                              </Link>
                            ) : (
                              sourceLabel(row.sourceType)
                            )}
                          </td>
                          <td className="py-1.5 text-xs">
                            {row.reference && href ? (
                              <Link className="underline" href={href}>
                                {row.reference}
                              </Link>
                            ) : (
                              (row.reference ?? "—")
                            )}
                          </td>
                          <td className="py-1.5">{row.description ?? row.memo ?? "—"}</td>
                          <td className="py-1.5 text-slate-500">{row.partyName ?? "—"}</td>
                          <td className="py-1.5 text-right tabular-nums">
                            {row.debit.isZero() ? "" : amount(row.debit)}
                          </td>
                          <td className="py-1.5 text-right tabular-nums">
                            {row.credit.isZero() ? "" : amount(row.credit)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="font-medium">
                      <td className="py-1.5" colSpan={6}>
                        {group.code} {group.name} — {amount(group.amount)}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{amount(group.debit)}</td>
                      <td className="py-1.5 text-right tabular-nums">{amount(group.credit)}</td>
                    </tr>
                  </tfoot>
                </DataTable>
              )}
            </section>
          ))}

          <DataTable>
            <tbody>
              <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-700">
                <td className="pt-2">
                  {detail.net === null ? (
                    <>
                      Total debits and credits
                      {/* Income is credit-normal and expenses are debit-normal,
                          so adding their figures together would state a number
                          that is on no report. */}
                      <span className="block text-xs font-normal text-slate-500">
                        These accounts do not share a normal side, so the columns are totalled
                        rather than netted.
                      </span>
                    </>
                  ) : (
                    <>
                      Total — {amount(detail.net)}
                      <span className="block text-xs font-normal text-slate-500">
                        The figure this was opened from, added from the accounts above.
                      </span>
                    </>
                  )}
                </td>
                <td className="pt-2 text-right tabular-nums">{amount(detail.totalDebit)}</td>
                <td className="pt-2 text-right tabular-nums">{amount(detail.totalCredit)}</td>
              </tr>
            </tbody>
          </DataTable>
        </Card>
      )}

      <div className="mt-4 flex flex-wrap gap-3 text-sm print:hidden">
        {[
          { label: "Profit & Loss", href: "/reports/profit-loss" },
          { label: "Balance Sheet", href: "/reports/balance-sheet" },
          { label: "Trial Balance", href: "/reports/trial-balance" },
        ].map((link) => (
          <Link key={link.href} className="underline" href={link.href}>
            {link.label}
          </Link>
        ))}
      </div>
    </>
  );
}
