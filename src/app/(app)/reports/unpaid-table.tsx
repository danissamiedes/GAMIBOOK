import Link from "next/link";
import { formatAccountingDate } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import type { UnpaidReport } from "@/lib/reports/unpaid";
import { Card, DataTable } from "@/components/ui";

/**
 * The open-documents table both unpaid reports are drawn with.
 *
 * Grouped by the party, with a count beside the name and a subtotal under
 * each group, because that is how the list is worked: everything owed to one
 * supplier is paid in one go, and everything a customer owes is chased in one
 * call. The columns are the ones a bookkeeper reads across — when it was
 * raised, what it is, its number, when it falls due, how late it is, what it
 * was for and what is left on it.
 */
export function UnpaidTable({
  report,
  baseCurrency,
  partyHref,
}: {
  report: UnpaidReport;
  baseCurrency: string;
  /** Where a party's name links to — their own page. */
  partyHref: (partyId: string) => string;
}) {
  const subtotal = "border-t border-slate-200 font-medium dark:border-slate-700";

  return (
    <Card>
      <DataTable>
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs tracking-wide text-slate-500 uppercase dark:border-slate-800">
            <th className="py-2">Date</th>
            <th className="py-2">Transaction type</th>
            <th className="py-2">Number</th>
            <th className="py-2">Due date</th>
            <th className="py-2 text-right">Past due</th>
            <th className="py-2 text-right">Amount</th>
            <th className="py-2 text-right">Open balance</th>
          </tr>
        </thead>
        {report.groups.map((group) => (
          <tbody key={group.partyId}>
            <tr className="bg-slate-50 dark:bg-slate-900/60">
              <th colSpan={7} className="py-2 text-left font-medium">
                <Link className="hover:underline" href={partyHref(group.partyId)}>
                  {group.partyName}
                </Link>{" "}
                <span className="text-slate-500">({group.documents.length})</span>
              </th>
            </tr>
            {group.documents.map((document) => (
              <tr key={document.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className="py-2 whitespace-nowrap">
                  <Link className="hover:underline" href={document.href}>
                    {formatAccountingDate(document.date)}
                  </Link>
                </td>
                <td className="py-2">
                  {document.type}
                  {/* What it was for, where the number alone says nothing. */}
                  {document.label && document.label !== document.number ? (
                    <span className="block text-xs text-slate-500">{document.label}</span>
                  ) : null}
                </td>
                <td className="py-2">{document.number ?? "—"}</td>
                <td className="py-2 whitespace-nowrap">
                  {formatAccountingDate(document.dueDate)}
                </td>
                {/* Not yet due is blank rather than a negative number of days:
                    "−12 days past due" is a riddle. */}
                <td className="py-2 text-right tabular-nums">
                  {document.pastDue > 0 ? document.pastDue : ""}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatMoney(document.amount.toFixed(2), document.currency)}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatMoney(document.openBalance.toFixed(2), document.currency)}
                </td>
              </tr>
            ))}
            <tr className={subtotal}>
              <td className="py-2" colSpan={5}>
                Total for {group.partyName}
              </td>
              <td className="py-2 text-right tabular-nums">
                {formatMoney(group.amount.toFixed(2), baseCurrency)}
              </td>
              <td className="py-2 text-right tabular-nums">
                {formatMoney(group.openBalance.toFixed(2), baseCurrency)}
              </td>
            </tr>
          </tbody>
        ))}
        <tfoot>
          <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-600">
            <td className="py-2" colSpan={5}>
              Total
            </td>
            <td className="py-2 text-right tabular-nums">
              {formatMoney(report.amount.toFixed(2), baseCurrency)}
            </td>
            <td className="py-2 text-right tabular-nums">
              {formatMoney(report.openBalance.toFixed(2), baseCurrency)}
            </td>
          </tr>
        </tfoot>
      </DataTable>
      {report.singleCurrency ? null : (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          Some documents are in another currency. Each line shows its own, and the totals are in{" "}
          {baseCurrency} at each document&rsquo;s rate.
        </p>
      )}
    </Card>
  );
}
