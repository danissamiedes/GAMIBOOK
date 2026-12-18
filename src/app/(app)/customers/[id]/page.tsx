import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { CustomerForm } from "../customer-form";
import { PartyNotes } from "@/components/party-notes";
import {
  CUSTOMER_TRANSACTIONS_COPY,
  PartyTabs,
  PartyTransactions,
} from "@/components/party-transactions";
import {
  customerTransactionCount,
  customerTransactions,
} from "@/lib/parties/customer-transactions";
import { isoDate, today } from "@/lib/dates";
import { resolvePeriod } from "@/lib/reports/date-filter";
import { Alert, Button, PageHeader } from "@/components/ui";

export const metadata = { title: pageTitle("Customer") };

/**
 * One customer, under two headings: what they are, and what we have invoiced
 * them. The same shape as a vendor's account, because it is the same
 * question asked from the other side of the ledger — and somebody who has
 * learned one screen should not have to learn the other.
 *
 * The tab is in the URL rather than in the browser, so a customer's account
 * can be linked to directly and a save comes back to the tab it was made on.
 */
export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    tab?: string;
    period?: string;
    from?: string;
    to?: string;
    saved?: string;
    error?: string;
    note?: string;
    noteSaved?: string;
    noteError?: string;
  }>;
}) {
  const scope = await sectionScope("SALES");
  const { id } = await params;
  const query = await searchParams;
  const { tab, saved, error, note, noteSaved, noteError } = query;
  // Transactions is what the page opens on; Details is a deliberate click.
  const showing = tab === "details" ? "details" : "transactions";

  const [customer, company] = await Promise.all([
    prisma.customer.findFirst({ where: { id, ...scope.where } }),
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
  ]);
  if (!customer) notFound();

  // Resolved here rather than above, because the named periods are the
  // company's financial year and that is only known once it is loaded.
  const period = resolvePeriod(query, today(), company.fiscalYearStartMonth);

  // Only the open tab is paid for: the other one needs a number, not a list.
  const transactions =
    showing === "transactions"
      ? await customerTransactions({
          companyId: scope.companyId,
          customerId: customer.id,
          from: period.from,
          to: period.to,
        })
      : null;
  const transactionCount =
    transactions?.rows.length ?? (await customerTransactionCount(scope.companyId, customer.id));

  return (
    <>
      <PageHeader
        title={customer.name}
        description={`Customer · ${customer.defaultCurrency} · ${customer.paymentTermsDays} day terms${
          customer.isActive ? "" : " · inactive"
        }`}
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <Link href="/customers">
          <Button variant="ghost">← Back to all customers list</Button>
        </Link>
        <Link href={`/invoices/new?customerId=${customer.id}`}>
          <Button variant="ghost">Record an invoice</Button>
        </Link>
      </div>

      {saved ? <Alert tone="success">Saved.</Alert> : null}

      <PartyTabs
        base={`/customers/${customer.id}`}
        active={showing}
        transactionCount={transactionCount}
        label="Customer"
      />

      {showing === "transactions" && transactions ? (
        <PartyTransactions
          rows={transactions.rows}
          totals={transactions.totals}
          truncated={transactions.truncated}
          baseCurrency={company.baseCurrency}
          base={`/customers/${customer.id}`}
          from={period.from ? isoDate(period.from) : ""}
          to={period.to ? isoDate(period.to) : ""}
          periodKey={period.key}
          emptyTitle="Nothing recorded against this customer yet"
          copy={CUSTOMER_TRANSACTIONS_COPY}
        />
      ) : (
      <div className="grid gap-6 lg:grid-cols-[1fr_1.3fr]">
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Main information
          </h2>
          <CustomerForm editing={customer} baseCurrency={company.baseCurrency} error={error} />
        </section>

        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Notes
          </h2>
          <PartyNotes
            scope={scope}
            party={{ customerId: customer.id }}
            back={`/customers/${customer.id}?tab=details`}
            timeZone={company.operatingTimeZone}
            openNoteId={note}
            saved={noteSaved === "1"}
            error={noteError}
          />
        </section>
      </div>
      )}
    </>
  );
}
