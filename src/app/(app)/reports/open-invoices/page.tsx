import Link from "next/link";
import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { partiesWithOpenDocuments, openInvoices } from "@/lib/reports/unpaid";
import { oneGroup } from "@/components/picker-options";
import { SearchSelect } from "@/components/search-select";
import { Button, Card, EmptyState, Field, Input, PageHeader } from "@/components/ui";
import { UnpaidTable } from "../unpaid-table";

export const metadata = { title: pageTitle("Open Invoices") };

/**
 * Open invoices (SPEC §18) — every invoice a customer has not finished
 * paying, grouped by who owes it.
 *
 * The mirror of the unpaid bills report, built from the same parts: the A/R
 * aging answers how old the debt is, and this answers which invoices make it
 * up, which is what somebody about to chase a customer needs in front of
 * them. A partly paid invoice shows its full amount beside what is left.
 */
export default async function OpenInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ asOf?: string; customerId?: string }>;
}) {
  const scope = await sectionScope("SALES");
  const params = await searchParams;
  const asOf = parseAccountingDate(params.asOf ?? "") ?? today();
  const customerId = params.customerId ?? "";

  const [company, customers] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    partiesWithOpenDocuments(scope.companyId, "receivables"),
  ]);

  const report = await openInvoices({
    companyId: scope.companyId,
    asOf,
    baseCurrency: company.baseCurrency,
    customerId: customerId || null,
  });

  return (
    <>
      <PageHeader
        title="Open Invoices"
        description={`${company.name} · as at ${formatAccountingDate(asOf)} · ${
          company.baseCurrency
        }`}
      />

      <Card className="mb-4 print:hidden">
        <form className="flex flex-wrap items-end gap-3">
          <Field label="As of">
            <Input type="date" name="asOf" defaultValue={isoDate(asOf)} />
          </Field>
          <Field label="Customer">
            <SearchSelect
              name="customerId"
              ariaLabel="Customer"
              groups={oneGroup(customers.map((row) => ({ value: row.id, label: row.name })))}
              defaultValue={customerId}
              emptyLabel="All customers"
              className="w-56"
            />
          </Field>
          <Button type="submit">Update</Button>
          <a href={`/reports/open-invoices/xlsx?asOf=${isoDate(asOf)}&customerId=${customerId}`}>
            <Button variant="secondary" type="button">
              Export to Excel
            </Button>
          </a>
          {customerId ? (
            <Link href={`/reports/open-invoices?asOf=${isoDate(asOf)}`}>
              <Button variant="ghost" type="button">
                Clear
              </Button>
            </Link>
          ) : null}
        </form>
      </Card>

      {report.groups.length === 0 ? (
        <EmptyState title="Nothing outstanding">
          {customerId
            ? "That customer has nothing open as at this date."
            : "No invoice has a balance as at this date. If you expected one, check the date above — a draft invoice is not yet owed."}
        </EmptyState>
      ) : (
        <UnpaidTable
          report={report}
          baseCurrency={company.baseCurrency}
          partyHref={(id) => `/customers/${id}`}
        />
      )}
    </>
  );
}
