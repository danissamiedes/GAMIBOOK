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
import { money } from "@/lib/money";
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

export const metadata = { title: pageTitle("Invoices") };

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  ISSUED: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  PARTIALLY_PAID:
    "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  PAID: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  VOID: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
};

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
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
  const { status } = params;
  const page = readPage(params);

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { fiscalYearStartMonth: true },
  });
  // The same period resolver the reports use, so "Last month" is the same
  // month here as on the sales report somebody is checking this against.
  const period = resolvePeriod(params, today(), company.fiscalYearStartMonth);
  const customerId = String(params.customerId || "");

  const invoiceWhere = {
    ...scope.where,
    ...(status && status !== "ALL"
      ? {
          status: status as
            | "DRAFT"
            | "ISSUED"
            | "PARTIALLY_PAID"
            | "PAID"
            | "VOID",
        }
      : {}),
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

  const [customers, invoices, total] = await Promise.all([
    // Every customer in the book, not only the ones on this page.
    prisma.customer.findMany({
      where: scope.where,
      select: { id: true, name: true, isActive: true },
      orderBy: { name: "asc" },
    }),
    prisma.invoice.findMany({
      where: invoiceWhere,
      include: { customer: { select: { name: true } } },
      orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
      skip: page.skip,
      take: page.take,
    }),
    prisma.invoice.count({ where: invoiceWhere }),
  ]);

  const summary = pageSummary(page, total, "invoice");
  const customerName = customers.find((c) => c.id === customerId)?.name ?? null;

  // Whether the screen is empty because there is nothing, or because the
  // filter excluded everything. Telling someone with 400 invoices that they
  // have none is worse than saying nothing.
  const filtering =
    Boolean(status && status !== "ALL") || period.active || Boolean(customerId);
  // Only asked when it can change the answer: the screen is empty and a filter
  // is on.
  const hiddenByFilter =
    invoices.length === 0 &&
    filtering &&
    (await prisma.invoice.count({ where: scope.where })) > 0;

  const now = today();

  /** A status button's link, keeping whatever else is being filtered on. */
  const tabQuery = (value: string) => {
    const query = new URLSearchParams();
    query.set("status", value);
    for (const key of ["period", "from", "to", "customerId"] as const) {
      if (params[key]) query.set(key, String(params[key]));
    }
    return query.toString();
  };

  return (
    <>
      <div className="mb-6 flex items-start justify-between gap-4">
        <PageHeader title="Invoices" />
        <div className="flex shrink-0 gap-2">
          {/* A sale paid on the spot is an invoice settled the same day, so
              the importer that makes them belongs next to the list they
              land in. */}
          <Link href="/sales-receipts/import">
            <Button variant="secondary">Import sales receipts</Button>
          </Link>
          <Link href="/invoices/new">
            <Button>New invoice</Button>
          </Link>
        </div>
      </div>

      {params.deleted ? (
        <Alert tone="success">
          Deleted. What it was is kept in the audit trail, and its numbers stay unused.
        </Alert>
      ) : null}

      <div className="mb-4 flex flex-wrap gap-2">
        {["ALL", "DRAFT", "ISSUED", "PARTIALLY_PAID", "PAID", "VOID"].map(
          (value) => (
            <Link key={value} href={`/invoices?${tabQuery(value)}`}>
              <Button
                variant={(status ?? "ALL") === value ? "primary" : "secondary"}
              >
                {value.replace("_", " ").toLowerCase()}
              </Button>
            </Link>
          ),
        )}
      </div>

      <Card className="mb-4">
        {/* A GET form, so the filters are in the address and a narrowed list
            is a link somebody can send. The status lives in the buttons above
            and rides along hidden, so applying dates does not drop it. */}
        <form className="flex flex-wrap items-end gap-3">
          {status ? <input type="hidden" name="status" value={status} /> : null}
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
          {period.active || customerId ? (
            <Link
              href={`/invoices?status=${status ?? "ALL"}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </Card>

      {invoices.length === 0 ? (
        hiddenByFilter ? (
          <EmptyState
            title="Nothing matches those filters"
            action={{ href: "/invoices", label: "Show all invoices" }}
          >
            {[
              status && status !== "ALL"
                ? status.replace("_", " ").toLowerCase()
                : "any status",
              period.label,
              customerName ?? "all customers",
            ].join(" · ")}. Other invoices exist — this just excludes them.
          </EmptyState>
        ) : (
          <EmptyState
            title="No invoices yet"
            action={{ href: "/invoices/new", label: "New invoice" }}
          >
            An invoice needs a customer and at least one line. Issuing it — not
            emailing it — is what posts it to the ledger and allocates its
            number.
          </EmptyState>
        )
      ) : (
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Number</th>
                <th className="py-2">Customer</th>
                <th className="py-2">Issued</th>
                <th className="py-2">Due</th>
                <th className="py-2">Status</th>
                <th className="py-2 text-right">Total</th>
                <th className="py-2 text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => {
                const overdue =
                  invoice.dueDate < now &&
                  money(invoice.balanceDue).greaterThan(0) &&
                  ["ISSUED", "PARTIALLY_PAID"].includes(invoice.status);
                return (
                  <tr
                    key={invoice.id}
                    className="border-b border-slate-100 dark:border-slate-800/60"
                  >
                    <td className="py-2 font-mono text-xs">
                      <Link
                        className="underline"
                        href={`/invoices/${invoice.id}`}
                      >
                        {invoice.invoiceNumber ?? "draft"}
                      </Link>
                    </td>
                    <td className="py-2">{invoice.customer.name}</td>
                    <td className="py-2">
                      {formatAccountingDate(invoice.issueDate)}
                    </td>
                    <td
                      className={`py-2 ${overdue ? "text-red-600 dark:text-red-400" : ""}`}
                    >
                      {formatAccountingDate(invoice.dueDate)}
                      {overdue ? " · overdue" : ""}
                    </td>
                    <td className="py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                          STATUS_STYLES[invoice.status]
                        }`}
                      >
                        {invoice.status.replace("_", " ").toLowerCase()}
                      </span>
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {formatMoney(
                        money(invoice.total).toFixed(2),
                        invoice.currency,
                      )}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {formatMoney(
                        money(invoice.balanceDue).toFixed(2),
                        invoice.currency,
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
          <Pagination
            summary={summary}
            previousHref={pageHref("/invoices", params, page.page - 1)}
            nextHref={pageHref("/invoices", params, page.page + 1)}
          />
        </Card>
      )}
    </>
  );
}
