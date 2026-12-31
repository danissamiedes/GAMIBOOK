import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { apAgingAccess } from "@/lib/payables/aging-access";
import { apAging, apBucketValues } from "@/lib/payables/aging";
import { agingBucketLabels } from "@/lib/invoices/aging";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import {
  Alert,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
} from "@/components/ui";

export const metadata = { title: pageTitle("A/P Aging") };

/** How many documents to name inline before linking to the rest. */
const INLINE_DOCUMENTS = 5;

/** And how many when narrowed to a single party. */
const FOCUSED_DOCUMENTS = 200;

/**
 * A/P aging (SPEC §18). Which kinds a viewer may see is decided by their
 * sections, not by a dropdown: a VENDORS-only user gets the regular-vendor
 * rows and cannot widen the filter (SPEC §2.1).
 */
export default async function ApAgingPage({
  searchParams,
}: {
  searchParams: Promise<{ asOf?: string; kind?: string; vendor?: string }>;
}) {
  const params = await searchParams;

  // Who sees which side is decided in one place, shared with the CSV and PDF
  // routes, so an export cannot be wider than the screen.
  const access = await apAgingAccess(params.kind);
  if (!access) redirect("/no-access?section=VENDORS");
  const { companyId, kind, seesConsultants, seesVendors } = access;

  const asOf = parseAccountingDate(params.asOf ?? "") ?? today();

  const [company, full] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: companyId } }),
    apAging({ companyId, asOf, kind }),
  ]);

  // One vendor at a time lists everything; the whole report names only the
  // oldest few per vendor, or a payables ledger with thousands of open
  // documents renders a page nobody can read.
  const focused = params.vendor
    ? (full.rows.find((row) => row.vendorId === params.vendor) ?? null)
    : null;
  const report = focused ? { ...full, rows: [focused] } : full;
  // Even focused on one party the list is bounded: a customer with three
  // thousand open documents is still three thousand entries in one cell.
  // Everything is in the full data export for whoever needs all of it.
  const inlineLimit = focused ? FOCUSED_DOCUMENTS : INLINE_DOCUMENTS;

  const labels = agingBucketLabels();
  const canSwitch = seesConsultants && seesVendors;
  // The exports follow whichever side is on screen.
  const kindQuery = kind ? `&kind=${kind}` : "";

  return (
    <>
      <PageHeader
        title="A/P Aging"
        description={`${company.name} · as at ${formatAccountingDate(asOf)} · ${
          kind === "CONSULTANT"
            ? "consultants"
            : kind === "REGULAR"
              ? "regular vendors"
              : "all payables"
        } · ${company.baseCurrency}`}
      />

      <Card className="mb-4 print:hidden">
        <form className="flex flex-wrap items-end gap-3">
          <Field label="As of">
            <Input
              type="date"
              name="asOf"
              defaultValue={isoDate(asOf)}
            />
          </Field>
          {canSwitch ? (
            <input type="hidden" name="kind" value={kind ?? ""} />
          ) : null}
          <Button type="submit">Update</Button>
          <a href={`/reports/ap-aging/xlsx?asOf=${isoDate(asOf)}${kindQuery}`}>
            <Button variant="secondary" type="button">
              Export to Excel
            </Button>
          </a>
          <a
            href={`/reports/ap-aging/pdf?asOf=${isoDate(asOf)}${kindQuery}`}
            target="_blank"
          >
            <Button variant="secondary" type="button">
              PDF
            </Button>
          </a>
        </form>
        {canSwitch ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {[
              { value: "", label: "All payables" },
              { value: "CONSULTANT", label: "Consultants" },
              { value: "REGULAR", label: "Regular vendors" },
            ].map((option) => (
              <Link
                key={option.label}
                href={`/reports/ap-aging?asOf=${isoDate(asOf)}${
                  option.value ? `&kind=${option.value}` : ""
                }`}
              >
                <Button
                  variant={
                    (kind ?? "") === option.value ? "primary" : "secondary"
                  }
                >
                  {option.label}
                </Button>
              </Link>
            ))}
          </div>
        ) : null}
      </Card>

      {report.tiesToLedger === false ? (
        <Alert tone="error">
          This aging totals {report.totals.total.toFixed(2)} but the A/P control
          account holds {report.controlBalance.toFixed(2)}. Investigate before
          relying on either figure.
        </Alert>
      ) : null}
      {report.mismatchedVendors.length > 0 ? (
        <Alert tone="error">
          {/* The total can tie while individual vendors are wrong in equal and
              opposite directions, which is how a cross-vendor payment used to
              hide. Naming the parties is the only way to see it. */}
          <p className="font-medium">
            The ledger and the open documents disagree for{" "}
            {report.mismatchedVendors.length === 1
              ? "one vendor"
              : `${report.mismatchedVendors.length} vendors`}
            , even though the total may look right.
          </p>
          <ul className="mt-2 space-y-1">
            {report.mismatchedVendors.map((row) => (
              <li key={row.vendorId}>
                {row.vendorName}: ledger {row.ledger.toFixed(2)}, open documents{" "}
                {row.documents.toFixed(2)}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {report.tiesToLedger === null ? (
        <Alert tone="info">
          Showing one kind of payable, so this total is a subset of the A/P
          control account ({report.controlBalance.toFixed(2)}{" "}
          {company.baseCurrency} in total).
        </Alert>
      ) : null}

      {focused ? (
        <Alert tone="info">
          Showing {focused.vendorName} only.{" "}
          <Link
            className="underline"
            href={`/reports/ap-aging?asOf=${isoDate(asOf)}${kind ? `&kind=${kind}` : ""}`}
          >
            Show every payee
          </Link>
        </Alert>
      ) : null}

      {report.rows.length === 0 ? (
        <EmptyState title="Nothing outstanding">
          No work order or bill has a balance as at this date. If you expected
          one, check the date above — an unapproved work order is not yet a
          payable.
        </EmptyState>
      ) : (
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Vendor</th>
                {labels.map((label) => (
                  <th key={label} className="py-2 text-right">
                    {label}
                  </th>
                ))}
                <th className="py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => (
                <tr
                  key={row.vendorId}
                  className="border-b border-slate-100 dark:border-slate-800/60"
                >
                  <td className="py-2">
                    {row.vendorName}
                    <span className="ml-2 text-[10px] uppercase tracking-wide text-slate-400">
                      {row.kind === "CONSULTANT" ? "consultant" : "vendor"}
                    </span>
                    <div className="text-xs text-slate-500">
                      {row.documents
                        .slice(0, inlineLimit)
                        .map((document, index) => (
                          <span key={document.id}>
                            {index > 0 ? " · " : ""}
                            {document.type === "workOrder" ? (
                              <Link
                                className="underline"
                                href={`/work-orders/${document.id}`}
                              >
                                {document.label}
                              </Link>
                            ) : document.type === "credit" ? (
                              // Credit the party has given and nothing has
                              // been set against yet: it lowers what is owed.
                              <Link
                                className="underline"
                                href={`/vendor-credits/${document.id}`}
                              >
                                {document.label} (credit)
                              </Link>
                            ) : (
                              document.label
                            )}
                            {document.daysOverdue > 0
                              ? ` (${document.daysOverdue}d)`
                              : ""}
                          </span>
                        ))}
                      {row.documents.length > inlineLimit ? (
                        <span>
                          {" · "}
                          <Link
                            className="underline"
                            href={`/reports/ap-aging?asOf=${isoDate(asOf)}${
                              kind ? `&kind=${kind}` : ""
                            }&vendor=${row.vendorId}`}
                          >
                            and {row.documents.length - inlineLimit} more
                          </Link>
                        </span>
                      ) : null}
                    </div>
                  </td>
                  {apBucketValues(row).map((value, index) => (
                    <td key={index} className="py-2 text-right tabular-nums">
                      {value.isZero() ? "" : value.toFixed(2)}
                    </td>
                  ))}
                  <td className="py-2 text-right font-medium tabular-nums">
                    {formatMoney(row.total.toFixed(2), company.baseCurrency)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-700">
                <td className="py-2">Total</td>
                {apBucketValues(report.totals).map((value, index) => (
                  <td key={index} className="py-2 text-right tabular-nums">
                    {value.toFixed(2)}
                  </td>
                ))}
                <td className="py-2 text-right tabular-nums">
                  {formatMoney(
                    report.totals.total.toFixed(2),
                    company.baseCurrency,
                  )}
                </td>
              </tr>
            </tfoot>
          </DataTable>
        </Card>
      )}
    </>
  );
}
