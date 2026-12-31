import { pageTitle } from "@/lib/brand";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import { money, sum } from "@/lib/money";
import { PeriodFields } from "@/components/period-select";
import { resolvePeriod } from "@/lib/reports/date-filter";
import { accountingDate } from "@/lib/ledger/post";
import {
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  PageHeader,
  Pagination,
  
} from "@/components/ui";
import { pageHref, pageSummary, readPage } from "@/lib/pagination";

export const metadata = { title: pageTitle("Sales receipts") };

/**
 * What has been sold and paid for on the spot (SPEC §8.3).
 *
 * Opening Sales receipts used to open a blank form, which answers a question
 * nobody asked on the way in: the first thing you want from a section is what
 * is in it. Recording one is a button on this page now, where every other
 * list keeps its "new".
 *
 * A receipt is an invoice and the payment that settled it the same day, so
 * the row links to that invoice — there is no second document, and nothing
 * here to drift out of step with the one that posted.
 */
export default async function SalesReceiptsPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    from?: string;
    to?: string;
    customerId?: string;
    page?: string;
    size?: string;
  }>;
}) {
  const scope = await sectionScope("SALES");
  const params = await searchParams;
  const page = readPage(params);

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { baseCurrency: true, fiscalYearStartMonth: true },
  });
  const period = resolvePeriod(params, today(), company.fiscalYearStartMonth);
  const customerId = String(params.customerId || "");

  const where = {
    ...scope.where,
    isSalesReceipt: true,
    ...(customerId ? { customerId } : {}),
    ...(period.from || period.to
      ? {
          issueDate: {
            ...(period.from ? { gte: accountingDate(period.from) } : {}),
            ...(period.to ? { lte: accountingDate(period.to) } : {}),
          },
        }
      : {}),
  };

  const [customers, receipts, total] = await Promise.all([
    // Every customer in the book, not only the ones on this page: the point of
    // a filter is to find what is not already in front of you.
    prisma.customer.findMany({
      where: scope.where,
      select: { id: true, name: true, isActive: true },
      orderBy: { name: "asc" },
    }),
    prisma.invoice.findMany({
      where,
      include: {
        customer: { select: { name: true } },
        lines: { select: { description: true }, orderBy: { lineNumber: "asc" } },
        applications: {
          select: { payment: { select: { reference: true, method: true, reversedAt: true } } },
        },
      },
      orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
      skip: page.skip,
      take: page.take,
    }),
    prisma.invoice.count({ where }),
  ]);

  const summary = pageSummary(page, total, "receipt");
  const filtered = period.active || Boolean(customerId);
  const customerName = customers.find((c) => c.id === customerId)?.name ?? null;
  // The page's own total, not the period's: saying otherwise over a paged
  // list is the quiet kind of wrong.
  const shown = sum(
    receipts
      .filter((receipt) => receipt.status !== "VOID")
      .map((receipt) => money(receipt.baseTotal)),
  );

  return (
    <>
      <div className="mb-6 flex items-start justify-between gap-4">
        <PageHeader
          title="Sales receipts"
          description="Sales paid on the spot. Each one is an invoice and its payment, both dated the same day, so none of them is ever receivable."
        />
        <div className="flex shrink-0 gap-2">
          <Link href="/sales-receipts/import">
            <Button variant="secondary">Import sales receipts</Button>
          </Link>
          <Link href="/sales-receipts/new">
            <Button>New sales receipt</Button>
          </Link>
        </div>
      </div>

      <Card className="mb-4">
        {/* A GET form, so the period is in the address and a filtered list is
            a link somebody can send. */}
        <form className="flex flex-wrap items-end gap-3">
          {/* Keyed on what it is showing. These fields are uncontrolled, and
              the client router keeps a component mounted across a navigation
              it thinks is the same screen — so without this, Clear would empty
              the list and leave the old name sitting in the box. */}
          <PeriodFields
            key={`${period.key}-${period.from?.getTime() ?? ""}-${period.to?.getTime() ?? ""}`}
            value={period.key}
            from={period.from ? isoDate(period.from) : ""}
            to={period.to ? isoDate(period.to) : ""}
          />
          <Field label="Customer">
            <SearchableSelect
              key={customerId || "all"}
              name="customerId"
              defaultValue={customerId}
              className="w-56"
            >
              <option value="">All customers</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                  {customer.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Button type="submit">Apply</Button>
          {filtered ? (
            <Link
              href="/sales-receipts"
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </Card>

      {receipts.length === 0 ? (
        filtered ? (
          <EmptyState title="Nothing matches those filters">
            {period.label} · {customerName ?? "All customers"}. Widen the dates
            or choose another customer — Clear puts the whole list back.
          </EmptyState>
        ) : (
        <EmptyState
          title="No sales receipts yet"
          action={{ href: "/sales-receipts/new", label: "New sales receipt" }}
        >
          A sales receipt is for a sale that was paid as it happened — cash over
          the counter, a card tapped, a transfer that arrived the same day. A
          sale to be paid later is an invoice instead.
        </EmptyState>
        )
      ) : (
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2 pr-2">Date</th>
                <th className="py-2 pr-2">Receipt</th>
                <th className="py-2 pr-2">Invoice</th>
                <th className="py-2 pr-2">Customer</th>
                <th className="py-2 pr-2">What was sold</th>
                <th className="py-2 pr-2">Method</th>
                <th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {receipts.map((receipt) => {
                const payment = receipt.applications[0]?.payment ?? null;
                const [first, ...rest] = receipt.lines;
                const voided = receipt.status === "VOID";
                return (
                  <tr
                    key={receipt.id}
                    className="border-b border-slate-100 align-top dark:border-slate-800/60"
                  >
                    <td className="py-2 pr-2 whitespace-nowrap text-sm">
                      {formatAccountingDate(receipt.issueDate)}
                    </td>
                    <td className="py-2 pr-2 font-mono text-xs">
                      {payment?.reference ?? "—"}
                    </td>
                    <td className="py-2 pr-2 font-mono text-xs">
                      {/* The receipt and the invoice it posted as are one
                          document, so there is one link and it goes there. */}
                      <Link className="underline" href={`/invoices/${receipt.id}`}>
                        {receipt.invoiceNumber ?? "draft"}
                      </Link>
                    </td>
                    <td className="py-2 pr-2 text-sm">{receipt.customer.name}</td>
                    <td className="py-2 pr-2 text-sm">
                      {first?.description ?? ""}
                      {rest.length > 0 ? (
                        <span className="text-slate-500">
                          {" "}
                          and {rest.length} more line{rest.length === 1 ? "" : "s"}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-2 text-sm">
                      {payment ? payment.method.toLowerCase().replace(/_/g, " ") : "—"}
                      {payment?.reversedAt ? (
                        <span className="block text-xs text-amber-700 dark:text-amber-500">
                          payment reversed
                        </span>
                      ) : null}
                    </td>
                    <td
                      className={`py-2 text-right tabular-nums text-sm ${
                        voided ? "text-slate-400 line-through" : ""
                      }`}
                    >
                      {formatMoney(money(receipt.total).toFixed(2), receipt.currency)}
                      {voided ? (
                        <span className="block text-xs uppercase tracking-wide text-red-600 no-underline dark:text-red-400">
                          void
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-300 font-semibold dark:border-slate-700">
                <td className="py-2 pr-2 text-sm" colSpan={6}>
                  On this page
                </td>
                <td className="py-2 text-right tabular-nums text-sm">
                  {formatMoney(shown.toFixed(2), company.baseCurrency)}
                </td>
              </tr>
            </tfoot>
          </DataTable>
          <Pagination
            summary={summary}
            previousHref={pageHref("/sales-receipts", params, page.page - 1)}
            nextHref={pageHref("/sales-receipts", params, page.page + 1)}
          />
        </Card>
      )}
    </>
  );
}
