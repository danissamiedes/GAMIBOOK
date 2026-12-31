import { pageTitle } from "@/lib/brand";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { PeriodFields } from "@/components/period-select";
import { resolvePeriod } from "@/lib/reports/date-filter";
import { accountingDate } from "@/lib/ledger/post";
import { formatMoney } from "@/lib/currency";
import {
  Alert,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  PageHeader,
  Pagination,
  
} from "@/components/ui";
import { pageHref, pageSummary, readPage } from "@/lib/pagination";

export const metadata = { title: pageTitle("Sales orders") };

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  CONFIRMED: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  INVOICED:
    "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  CANCELLED: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
};

export default async function SalesOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    from?: string;
    to?: string;
    customerId?: string;
    page?: string;
    size?: string;
    deleted?: string;
  }>;
}) {
  const scope = await sectionScope("SALES");

  const params = await searchParams;
  const page = readPage(params);

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { fiscalYearStartMonth: true },
  });
  // The same period resolver the reports use, on the date the order carries.
  const period = resolvePeriod(params, today(), company.fiscalYearStartMonth);
  const customerId = String(params.customerId || "");

  const where = {
    ...scope.where,
    ...(customerId ? { customerId } : {}),
    ...(period.from || period.to
      ? {
          orderDate: {
            ...(period.from ? { gte: accountingDate(period.from) } : {}),
            ...(period.to ? { lte: accountingDate(period.to) } : {}),
          },
        }
      : {}),
  };

  const [customers, total, orders] = await Promise.all([
    // Every customer in the book, not only the ones on this page.
    prisma.customer.findMany({
      where: scope.where,
      select: { id: true, name: true, isActive: true },
      orderBy: { name: "asc" },
    }),
    prisma.salesOrder.count({ where }),
    prisma.salesOrder.findMany({
      where,
      include: {
        customer: { select: { name: true } },
        invoice: { select: { id: true, invoiceNumber: true } },
      },
      orderBy: [{ orderDate: "desc" }, { createdAt: "desc" }],
      skip: page.skip,
      take: page.take,
    }),
  ]);

  const summary = pageSummary(page, total, "order");
  const filtered = period.active || Boolean(customerId);
  const customerName = customers.find((c) => c.id === customerId)?.name ?? null;

  const agreed = orders
    .filter((order) => order.status === "CONFIRMED")
    .reduce((total, order) => total + Number(order.total), 0);

  return (
    <>
      <div className="mb-6 flex items-start justify-between gap-4">
        <PageHeader
          title="Sales orders"
          description="What customers have agreed to buy. Nothing here posts to the ledger — invoicing does that."
        />
        <Link href="/sales-orders/new">
          <Button>New sales order</Button>
        </Link>
      </div>

      {params.deleted ? (
        <Alert tone="success">
          Deleted. What it was is kept in the audit trail, and its numbers stay unused.
        </Alert>
      ) : null}

      <Card className="mb-4">
        {/* A GET form, so the filters are in the address and a narrowed list
            is a link somebody can send. */}
        <form className="flex flex-wrap items-end gap-3">
          {/* Keyed on what it is showing: these fields are uncontrolled, and
              the client router keeps a component mounted across a navigation
              it thinks is the same screen. */}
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
              href="/sales-orders"
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </Card>

      {orders.length === 0 ? (
        filtered ? (
          <EmptyState title="Nothing matches those filters">
            {period.label} · {customerName ?? "All customers"}. Widen the dates
            or choose another customer — Clear puts the whole list back.
          </EmptyState>
        ) : (
          <EmptyState title="No sales orders yet">
            Use one when work is agreed but not yet billable.
          </EmptyState>
        )
      ) : (
        <>
          <Card className="mb-4">
            <p className="text-xs uppercase tracking-wide text-slate-500">
              Confirmed and not yet invoiced
            </p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {agreed.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Deliberately absent from the P&amp;L — this is agreed work, not
              revenue.
            </p>
          </Card>

          <Card>
            <DataTable>
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th className="py-2">Number</th>
                  <th className="py-2">Customer</th>
                  <th className="py-2">Date</th>
                  <th className="py-2">Status</th>
                  <th className="py-2">Invoice</th>
                  <th className="py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr
                    key={order.id}
                    className="border-b border-slate-100 dark:border-slate-800/60"
                  >
                    <td className="py-2 font-mono text-xs">
                      <Link
                        className="underline"
                        href={`/sales-orders/${order.id}`}
                      >
                        {order.orderNumber ?? "draft"}
                      </Link>
                    </td>
                    <td className="py-2">{order.customer.name}</td>
                    <td className="py-2">
                      {formatAccountingDate(order.orderDate)}
                    </td>
                    <td className="py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                          STATUS_STYLES[order.status]
                        }`}
                      >
                        {order.status.toLowerCase()}
                      </span>
                    </td>
                    <td className="py-2 text-xs">
                      {order.invoice ? (
                        <Link
                          className="underline"
                          href={`/invoices/${order.invoice.id}`}
                        >
                          {order.invoice.invoiceNumber ?? "draft"}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {formatMoney(order.total.toFixed(2), order.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            <Pagination
              summary={summary}
              previousHref={pageHref("/sales-orders", params, page.page - 1)}
              nextHref={pageHref("/sales-orders", params, page.page + 1)}
            />
          </Card>
        </>
      )}
    </>
  );
}
