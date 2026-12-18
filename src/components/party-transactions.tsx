import Link from "next/link";
import { formatMoney } from "@/lib/currency";
import { formatAccountingDate } from "@/lib/dates";
import {
  isCreditSide,
  PARTY_TRANSACTION_LIMIT,
  type PartyTotals,
  type PartyTransaction,
} from "@/lib/parties/transactions";
import { Alert, Button, Card, DataTable, EmptyState } from "@/components/ui";
import { PeriodFields } from "@/components/period-select";
import type { PeriodKey } from "@/lib/reports/date-filter";

/**
 * The two faces of a party's record (SPEC §6).
 *
 * Plain links rather than a client-side switch: a tab is a different question
 * about the same party, so it deserves its own address — one that can be
 * bookmarked, opened in a second tab, and come back to after a save.
 *
 * Transactions comes first and opens by default, because "what have we had
 * from them and what do we owe" is why somebody clicks a name; the fields
 * that describe them are what you go to when you need to change something.
 */
export function PartyTabs({
  base,
  active,
  transactionCount,
  label,
}: {
  base: string;
  active: "details" | "transactions";
  transactionCount: number;
  /** What this record is, for anyone listening rather than looking. */
  label: string;
}) {
  const tabs = [
    {
      key: "transactions" as const,
      label: `Transactions${transactionCount > 0 ? ` (${transactionCount})` : ""}`,
      href: base,
    },
    { key: "details" as const, label: "Details", href: `${base}?tab=details` },
  ];

  return (
    <div
      className="mb-4 flex gap-1 border-b border-slate-200 dark:border-slate-800"
      role="tablist"
      aria-label={`${label} record`}
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          role="tab"
          aria-selected={active === tab.key}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            active === tab.key
              ? "border-brand-600 text-brand-700 dark:border-brand-500 dark:text-brand-400"
              : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </div>
  );
}

/**
 * The words that differ between the two sides of the ledger.
 *
 * The tab is the same table either way — documents, amounts, what is still
 * owed — but a vendor bills us and a customer is billed, and a screen that
 * says "Total billed" over a customer's invoices is a screen somebody has to
 * stop and translate. Only the wording is a prop; none of the arithmetic is.
 */
export type PartyTransactionsCopy = {
  /** The three figures across the top. */
  billed: string;
  settled: string;
  outstanding: string;
  /** Which documents land here, for the empty states. */
  documents: string;
  /** Where the rest of the history lives, for the truncation note. */
  elsewhere: string;
};

export const VENDOR_TRANSACTIONS_COPY: PartyTransactionsCopy = {
  billed: "Total billed",
  settled: "Paid",
  outstanding: "Still owed",
  documents: "Bills, direct expenses, work orders and payments",
  elsewhere: "The A/P aging and the general ledger hold the rest.",
};

export const CUSTOMER_TRANSACTIONS_COPY: PartyTransactionsCopy = {
  billed: "Total invoiced",
  settled: "Received",
  outstanding: "Still owed",
  documents: "Invoices, sales orders and payments",
  elsewhere: "The A/R aging and the general ledger hold the rest.",
};

/**
 * What this party has billed, and what has been paid.
 *
 * The amounts shown are each document's own — a bill in USD reads in USD —
 * with the totals in base currency, because adding currencies together is the
 * one thing a total must never quietly do.
 */
export function PartyTransactions({
  rows,
  totals,
  truncated,
  baseCurrency,
  emptyTitle,
  base,
  periodKey,
  from,
  to,
  copy = VENDOR_TRANSACTIONS_COPY,
}: {
  rows: PartyTransaction[];
  totals: PartyTotals;
  truncated: boolean;
  baseCurrency: string;
  emptyTitle: string;
  /** This party's page, which the filter form and the export hang off. */
  base: string;
  /** Which named period is chosen, so the dropdown can show it. */
  periodKey: PeriodKey;
  /** The period being shown, as yyyy-mm-dd, or "" for all dates. */
  from: string;
  to: string;
  /** Vendor wording unless this says otherwise. */
  copy?: PartyTransactionsCopy;
}) {
  const filtered = Boolean(from || to);
  const exportQuery = new URLSearchParams();
  if (from) exportQuery.set("from", from);
  if (to) exportQuery.set("to", to);
  const exportHref = `${base}/export${exportQuery.size > 0 ? `?${exportQuery}` : ""}`;

  const period = (
    <Card className="mb-4">
      {/* A GET form, so the period is in the address: a filtered account is a
          link somebody can send to their accountant. */}
      <form className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="tab" value="transactions" />
        <PeriodFields value={periodKey} from={from} to={to} />
        <Button type="submit">Apply</Button>
        <a href={exportHref} className="ml-auto">
          <Button type="button" variant="secondary">
            Export to Excel
          </Button>
        </a>
      </form>
    </Card>
  );

  if (rows.length === 0) {
    return (
      <>
        {period}
        <EmptyState title={filtered ? "Nothing in that period" : emptyTitle}>
          {filtered
            ? `${copy.documents} dated in the chosen period would appear here. Try a wider period, or clear it.`
            : `${copy.documents} recorded against this record will all appear here.`}
        </EmptyState>
      </>
    );
  }

  return (
    <>
      {period}
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">{copy.billed}</p>
          <p className="text-2xl font-bold tabular-nums">
            {formatMoney(totals.spend.toFixed(2), baseCurrency)}
          </p>
        </Card>
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">{copy.settled}</p>
          <p className="text-2xl font-bold tabular-nums">
            {formatMoney(totals.paid.toFixed(2), baseCurrency)}
          </p>
        </Card>
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">{copy.outstanding}</p>
          <p
            className={`text-2xl font-bold tabular-nums ${
              totals.outstanding.greaterThan(0) ? "text-amber-700 dark:text-amber-500" : ""
            }`}
          >
            {formatMoney(totals.outstanding.toFixed(2), baseCurrency)}
          </p>
        </Card>
      </div>

      <Card>
        {truncated ? (
          <Alert tone="info">
            The most recent {PARTY_TRANSACTION_LIMIT} documents. {copy.elsewhere}
          </Alert>
        ) : null}

        <DataTable>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
              <th className="py-2 pr-2">Date</th>
              <th className="py-2 pr-2">Type</th>
              <th className="py-2 pr-2">Reference</th>
              <th className="py-2 pr-2">Description</th>
              <th className="py-2 pr-2 text-right">Amount</th>
              <th className="py-2 pr-4 text-right">Still owed</th>
              <th className="py-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={`${row.kind}-${row.id}`}
                className="border-b border-slate-100 align-top dark:border-slate-800/60"
              >
                <td className="py-2 pr-2 whitespace-nowrap text-sm">
                  {formatAccountingDate(row.date)}
                </td>
                <td className="py-2 pr-2 text-sm">
                  {/* The reference is the way in, so a document with none is
                      opened by its type instead: every row has exactly one
                      link, and it is never the date. */}
                  {row.reference ? (
                    row.label
                  ) : (
                    <Link href={row.href} className="underline decoration-dotted underline-offset-2">
                      {row.label}
                    </Link>
                  )}
                </td>
                <td className="py-2 pr-2 font-mono text-xs">
                  {row.reference ? (
                    <Link href={row.href} className="underline decoration-dotted underline-offset-2">
                      {row.reference}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="py-2 pr-2 text-sm">{row.description}</td>
                <td
                  className={`py-2 pr-2 text-right tabular-nums text-sm ${
                    isCreditSide(row.kind) ? "text-emerald-700 dark:text-emerald-500" : ""
                  }`}
                >
                  {isCreditSide(row.kind) ? "− " : ""}
                  {formatMoney(row.amount.toFixed(2), row.currency)}
                  {row.currency !== baseCurrency ? (
                    <span className="block text-xs text-slate-500">
                      {formatMoney(row.baseAmount.toFixed(2), baseCurrency)}
                    </span>
                  ) : null}
                </td>
                <td className="py-2 pr-4 text-right tabular-nums text-sm">
                  {row.outstanding && row.outstanding.greaterThan(0)
                    ? formatMoney(row.outstanding.toFixed(2), baseCurrency)
                    : "—"}
                </td>
                <td className="py-2 text-sm">{row.status}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Card>
    </>
  );
}
