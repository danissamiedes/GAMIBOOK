import Link from "next/link";
import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { partiesWithOpenDocuments, unpaidBills } from "@/lib/reports/unpaid";
import { oneGroup } from "@/components/picker-options";
import { SearchSelect } from "@/components/search-select";
import { Button, Card, EmptyState, Field, Input, PageHeader } from "@/components/ui";
import { UnpaidTable } from "../unpaid-table";

export const metadata = { title: pageTitle("Unpaid Bills") };

/**
 * Unpaid bills (SPEC §18) — every bill, work order and credit note with a
 * balance left on it, grouped by who is owed.
 *
 * The A/P aging answers how old the debt is; this answers which documents
 * make it up, which is what somebody about to pay suppliers actually needs in
 * front of them. Both read the same "open as at a date" query, so the two
 * reports cannot disagree.
 */
export default async function UnpaidBillsPage({
  searchParams,
}: {
  searchParams: Promise<{ asOf?: string; vendorId?: string }>;
}) {
  const scope = await sectionScope("VENDORS");
  const params = await searchParams;
  const asOf = parseAccountingDate(params.asOf ?? "") ?? today();
  const vendorId = params.vendorId ?? "";

  const [company, vendors] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    partiesWithOpenDocuments(scope.companyId, "payables"),
  ]);

  const report = await unpaidBills({
    companyId: scope.companyId,
    asOf,
    baseCurrency: company.baseCurrency,
    vendorId: vendorId || null,
  });

  return (
    <>
      <PageHeader
        title="Unpaid Bills"
        description={`${company.name} · as at ${formatAccountingDate(asOf)} · ${
          company.baseCurrency
        }`}
      />

      <Card className="mb-4 print:hidden">
        <form className="flex flex-wrap items-end gap-3">
          <Field label="As of">
            <Input type="date" name="asOf" defaultValue={isoDate(asOf)} />
          </Field>
          <Field label="Payee">
            <SearchSelect
              name="vendorId"
              ariaLabel="Payee"
              groups={oneGroup(vendors.map((row) => ({ value: row.id, label: row.name })))}
              defaultValue={vendorId}
              emptyLabel="All payees"
              className="w-56"
            />
          </Field>
          <Button type="submit">Update</Button>
          <a href={`/reports/unpaid-bills/xlsx?asOf=${isoDate(asOf)}&vendorId=${vendorId}`}>
            <Button variant="secondary" type="button">
              Export to Excel
            </Button>
          </a>
          {vendorId ? (
            <Link href={`/reports/unpaid-bills?asOf=${isoDate(asOf)}`}>
              <Button variant="ghost" type="button">
                Clear
              </Button>
            </Link>
          ) : null}
        </form>
      </Card>

      {report.groups.length === 0 ? (
        <EmptyState title="Nothing outstanding">
          {vendorId
            ? "That payee has nothing open as at this date."
            : "No bill, work order or credit note has a balance as at this date. If you expected one, check the date above."}
        </EmptyState>
      ) : (
        <UnpaidTable
          report={report}
          baseCurrency={company.baseCurrency}
          partyHref={(id) => `/vendors/${id}`}
        />
      )}
    </>
  );
}
