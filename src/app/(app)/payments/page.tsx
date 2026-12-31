import { pageTitle } from "@/lib/brand";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { formatAccountingDate } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import { money, sum } from "@/lib/money";
import {
  Alert,
  Card,
  DataTable,
  EmptyState,
  PageHeader,
  Pagination,
} from "@/components/ui";
import { ListTaskDialog, TaskCell, openTaskCounts } from "@/components/list-tasks";
import { PaymentLines } from "@/components/payment-lines";
import { pageHref, pageSummary, readPage } from "@/lib/pagination";
import {
  deletePayment,
  recordPayment,
  whyNotDeletablePayment,
} from "@/lib/invoices/payments";
import { PostingError } from "@/lib/errors";
import { failTo } from "@/lib/fail";
import { redirect } from "next/navigation";
import { isoDate, parseAccountingDate, today } from "@/lib/dates";
import { parseMoney } from "@/lib/money";
import { withParentNames } from "@/lib/ledger/account-tree";
import { writeAudit } from "@/lib/audit";
import { Button, Field, Input, Select } from "@/components/ui";

export const metadata = { title: pageTitle("Customer payments") };

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    page?: string;
    customer?: string;
    recorded?: string;
    saved?: string;
    error?: string;
    delete?: string;
    deleted?: string;
    task?: string;
    taskSaved?: string;
    taskError?: string;
  }>;
}) {
  const scope = await sectionScope("SALES");

  const params = await searchParams;
  const page = readPage(params);
  const total = await prisma.payment.count({ where: scope.where });
  const summary = pageSummary(page, total, "payment");

  const payments = await prisma.payment.findMany({
    where: scope.where,
    include: {
      customer: { select: { name: true } },
      applications: {
        include: { invoice: { select: { id: true, invoiceNumber: true } } },
      },
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    skip: page.skip,
    take: page.take,
  });

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { booksClosedThrough: true, baseCurrency: true },
  });

  // Everything the record form needs. The customer named by ?customer= is
  // looked up among this company's own, so a stale link or a guessed id gets
  // no invoices rather than somebody else's.
  const [customers, depositAccounts] = await Promise.all([
    prisma.customer.findMany({
      where: { ...scope.where, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, defaultCurrency: true },
    }),
    prisma.account
      .findMany({
        where: {
          ...scope.where,
          isActive: true,
          subtype: { in: ["CASH", "UNDEPOSITED_FUNDS"] },
        },
        orderBy: { code: "asc" },
      })
      .then((rows) => withParentNames(scope.companyId, rows)),
  ]);

  const payer = params.customer
    ? (customers.find((customer) => customer.id === params.customer) ?? null)
    : null;
  const openInvoices = payer
    ? await prisma.invoice.findMany({
        where: {
          ...scope.where,
          customerId: payer.id,
          status: { in: ["ISSUED", "PARTIALLY_PAID"] },
        },
        orderBy: { dueDate: "asc" },
        select: {
          id: true,
          invoiceNumber: true,
          dueDate: true,
          currency: true,
          balanceDue: true,
        },
      })
    : [];
  const owing = sum(openInvoices.map((invoice) => money(invoice.balanceDue)));
  // One currency per payment: the service will not settle an invoice in a
  // currency other than its own. The oldest open invoice decides, and anything
  // else is flagged below rather than silently refused on submit.
  const payCurrency =
    openInvoices[0]?.currency ?? payer?.defaultCurrency ?? company.baseCurrency;

  /*
   * Deletability for the whole page, worked out with the same rule the delete
   * enforces so the button and the action never disagree. Two queries for the
   * page rather than two per row.
   */
  const liveIds = payments.filter((payment) => !payment.reversedAt).map((payment) => payment.id);
  const taskCounts = await openTaskCounts(scope, "paymentId", payments.map((p) => p.id));
  const taskFor = params.task
    ? (payments.find((entry) => entry.id === params.task) ?? null)
    : null;
  const [postings, bankMatches] = await Promise.all([
    liveIds.length
      ? prisma.journalEntry.findMany({
          where: {
            ...scope.where,
            sourceType: "INVOICE_PAYMENT" as const,
            sourceId: { in: liveIds },
          },
          select: {
            id: true,
            sourceId: true,
            postedAt: true,
            date: true,
            createdByUserId: true,
            reversedByEntryId: true,
          },
        })
      : [],
    liveIds.length
      ? prisma.bankTransaction.findMany({
          where: { ...scope.where, matchedPaymentId: { in: liveIds } },
          select: { matchedPaymentId: true },
        })
      : [],
  ]);

  // A payment with two postings is not deletable and the map keeps only one,
  // so count them separately and let the count decide.
  const postingCount = new Map<string, number>();
  for (const posting of postings) {
    postingCount.set(posting.sourceId!, (postingCount.get(posting.sourceId!) ?? 0) + 1);
  }
  const postingBySource = new Map(postings.map((posting) => [posting.sourceId!, posting]));
  const matchCount = new Map<string, number>();
  for (const match of bankMatches) {
    matchCount.set(match.matchedPaymentId!, (matchCount.get(match.matchedPaymentId!) ?? 0) + 1);
  }

  function deleteRefusal(payment: (typeof payments)[number]): string | null {
    return whyNotDeletablePayment({
      payment,
      entry: postingBySource.get(payment.id) ?? null,
      postings: postingCount.get(payment.id) ?? 0,
      bankMatchCount: matchCount.get(payment.id) ?? 0,
      booksClosedThrough: company.booksClosedThrough,
    });
  }

  // The row named by ?delete=, and only if it is genuinely deletable: a stale
  // link or a guessed id gets no confirmation screen.
  const pendingDelete = params.delete
    ? (payments.find(
        (payment) => payment.id === params.delete && deleteRefusal(payment) === null,
      ) ?? null)
    : null;

  async function pay(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    const customerId = String(formData.get("customerId") || "");
    const back = `/payments?customer=${customerId}`;

    const applications: { invoiceId: string; amountApplied: string }[] = [];
    for (const [field, value] of formData.entries()) {
      const match = /^apply-(.+)$/.exec(field);
      if (!match) continue;
      const applied = parseMoney(String(value));
      if (!applied || applied.lessThanOrEqualTo(0)) continue;
      applications.push({ invoiceId: match[1], amountApplied: applied.toFixed(2) });
    }

    const amount = parseMoney(String(formData.get("amount") || ""));
    if (!amount || amount.lessThanOrEqualTo(0)) failTo(back, "Enter the amount received");

    try {
      // The service re-proves the customer, the deposit account and every
      // invoice against the company; this form is not the guard.
      const { payment } = await recordPayment({
        companyId: inner.companyId,
        customerId,
        date: parseAccountingDate(String(formData.get("date") || "")) ?? today(),
        amount: amount!.toFixed(2),
        currency: String(formData.get("currency") || ""),
        fxRate: parseMoney(String(formData.get("fxRate") || "1")) ?? 1,
        depositAccountId: String(formData.get("depositAccountId") || ""),
        method: String(formData.get("method") || "BANK_TRANSFER") as "BANK_TRANSFER",
        reference: String(formData.get("reference") || "").trim() || null,
        notes: String(formData.get("notes") || "").trim() || null,
        applications,
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "payment.recorded",
        entityType: "Payment",
        entityId: payment.id,
        summary: `${amount!.toFixed(2)} across ${applications.length} invoice(s)`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(back, thrown.message);
      throw thrown;
    }
    redirect("/payments?recorded=1");
  }

  async function remove(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    const paymentId = String(formData.get("paymentId"));
    try {
      // The service re-checks every rule; this form is not the guard.
      await deletePayment({ companyId: inner.companyId, paymentId, userId: inner.userId });
    } catch (caught) {
      if (caught instanceof PostingError) failTo("/payments", caught.message);
      throw caught;
    }
    redirect("/payments?deleted=1");
  }

  return (
    <>
      <PageHeader
        title="Customer payments"
        description="Money in. Reversal deletes nothing."
      />
      {params.error ? <Alert tone="error">{params.error}</Alert> : null}
      {params.taskError ? (
        <Alert tone="error">{decodeURIComponent(params.taskError)}</Alert>
      ) : null}
      {params.taskSaved ? <Alert tone="success">Task saved.</Alert> : null}
      {taskFor ? (
        <ListTaskDialog
          scope={scope}
          field="paymentId"
          documentId={taskFor.id}
          back="/payments"
          title={`Task on the payment of ${formatAccountingDate(taskFor.date)}`}
        />
      ) : null}
      {params.saved ? (
        <Alert tone="success">
          Saved. The original entry was reversed and the corrected one posted in
          its place.
        </Alert>
      ) : null}
      {params.recorded ? (
        <Alert tone="success">
          Payment recorded. Whatever was left unapplied is sitting as a credit on
          the customer&rsquo;s account.
        </Alert>
      ) : null}
      {params.deleted ? (
        <Alert tone="success">
          Payment deleted. What it was is kept in the audit trail, and its journal entry number
          stays unused.
        </Alert>
      ) : null}

      {pendingDelete ? (
        <Card className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-red-700 dark:text-red-300">
            Delete this payment for good?
          </h2>
          <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
            {formatMoney(pendingDelete.amount.toFixed(2), pendingDelete.currency)} from{" "}
            {pendingDelete.customer.name} on {formatAccountingDate(pendingDelete.date)}, and its
            journal entry, will be removed as if the payment had never been recorded.{" "}
            {pendingDelete.applications.length === 1
              ? "The invoice it settled goes back to unpaid."
              : pendingDelete.applications.length > 1
                ? `The ${pendingDelete.applications.length} invoices it settled go back to unpaid.`
                : ""}{" "}
            Only the audit trail will remember it. To keep the correction on the record instead,
            reverse it.
          </p>
          <div className="flex items-center gap-2">
            <form action={remove}>
              <input type="hidden" name="paymentId" value={pendingDelete.id} />
              <Button variant="danger" type="submit">
                Delete permanently
              </Button>
            </form>
            <Link
              href="/payments"
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </div>
        </Card>
      ) : null}

      {payments.length === 0 ? (
        <EmptyState title="No payments recorded yet">
          Record the first one below, or from an open invoice.
        </EmptyState>
      ) : (
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Date</th>
                <th className="py-2">Customer</th>
                <th className="py-2">Applied to</th>
                <th className="py-2">Method</th>
                <th className="py-2 text-right">Amount</th>
                <th className="py-2 text-right">Unapplied</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payments.map((payment) => {
                const applied = sum(
                  payment.applications.map((application) =>
                    money(application.amountApplied),
                  ),
                );
                const unapplied = money(payment.amount).minus(applied);
                return (
                  <tr
                    key={payment.id}
                    className="border-b border-slate-100 dark:border-slate-800/60"
                  >
                    <td className="py-2">
                      {formatAccountingDate(payment.date)}
                    </td>
                    <td className="py-2">
                      {payment.customer.name}
                      {payment.reversedAt ? (
                        <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-red-800 dark:bg-red-950 dark:text-red-200">
                          reversed
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2">
                      {payment.applications.length === 0
                        ? "—"
                        : payment.applications.map((application, index) => (
                            <span key={application.id}>
                              {index > 0 ? ", " : ""}
                              <Link
                                className="underline"
                                href={`/invoices/${application.invoice.id}`}
                              >
                                {application.invoice.invoiceNumber ?? "draft"}
                              </Link>
                            </span>
                          ))}
                    </td>
                    <td className="py-2 text-slate-500">
                      {payment.method.replace("_", " ").toLowerCase()}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {formatMoney(payment.amount.toFixed(2), payment.currency)}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {unapplied.isZero()
                        ? "—"
                        : formatMoney(unapplied.toFixed(2), payment.currency)}
                    </td>
                    <td className="py-2 text-right">
                      <div className="flex items-center justify-end">
                        {payment.reversedAt ? null : (
                          <Link
                            href={`/payments/${payment.id}/edit`}
                            className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-brand-50 hover:text-brand-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            Edit
                          </Link>
                        )}
                        <TaskCell
                          href={`/payments?task=${payment.id}`}
                          open={taskCounts.get(payment.id) ?? 0}
                        />
                        {deleteRefusal(payment) === null ? (
                          // A link, not a submit: deleting is irreversible, so
                          // it takes a second screen saying what will go.
                          <Link
                            href={`/payments?delete=${payment.id}`}
                            className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950"
                          >
                            Delete
                          </Link>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
          <Pagination
            summary={summary}
            previousHref={pageHref("/payments", params, page.page - 1)}
            nextHref={pageHref("/payments", params, page.page + 1)}
          />
        </Card>
      )}

      <Card tone="muted" className="mt-4" id="record">
        <h2 className="mb-3 text-sm font-semibold">Record a payment</h2>

        {/* Choosing who paid reloads with their open invoices: one transfer
            often settles several of them at once. */}
        <form className="mb-4">
          <Field label="Paid by">
            <Select name="customer" defaultValue={payer?.id ?? ""}>
              <option value="">Select&hellip;</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button className="mt-2" variant="secondary" type="submit">
            Show what is open
          </Button>
        </form>

        {customers.length === 0 ? (
          <Alert tone="info">
            There are no customers yet.{" "}
            <Link className="underline" href="/customers/new">
              Add one
            </Link>{" "}
            and their payments can be recorded here.
          </Alert>
        ) : payer === null ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Pick who paid to see their open invoices.
          </p>
        ) : depositAccounts.length === 0 ? (
          <Alert tone="warning">
            There is no cash or undeposited-funds account for the money to land
            in. Add one in the{" "}
            <Link className="underline" href="/accounts">
              chart of accounts
            </Link>
            .
          </Alert>
        ) : (
          <form action={pay} className="space-y-3">
            <input type="hidden" name="customerId" value={payer.id} />
            <input type="hidden" name="currency" value={payCurrency} />

            {openInvoices.length === 0 ? (
              <Alert tone="info">
                {payer.name} has nothing outstanding. A payment recorded now sits
                as a credit on their account until an invoice is there to settle.
              </Alert>
            ) : (
              <PaymentLines
                currency={payCurrency}
                lines={openInvoices.map((invoice) => ({
                  name: `apply-${invoice.id}`,
                  label: `Invoice ${invoice.invoiceNumber ?? "draft"}`,
                  dueLabel: `due ${formatAccountingDate(invoice.dueDate)}`,
                  owing: money(invoice.balanceDue).toFixed(2),
                  currency: invoice.currency,
                  defaultAmount: money(invoice.balanceDue).toFixed(2),
                }))}
              />
            )}

            {new Set(openInvoices.map((invoice) => invoice.currency)).size > 1 ? (
              <Alert tone="warning">
                {payer.name} has invoices in more than one currency, and a payment
                settles one currency at a time. Clear the amounts on the others,
                and set the amount received to match what is left.
              </Alert>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Date">
                <Input type="date" name="date" defaultValue={isoDate(today())} />
              </Field>
              <Field
                label={`Amount received (${payCurrency})`}
                hint="Anything left unapplied stays as a credit on account."
              >
                <Input
                  name="amount"
                  inputMode="decimal"
                  defaultValue={owing.greaterThan(0) ? owing.toFixed(2) : ""}
                />
              </Field>
              <Field label="Deposited to">
                <SearchableSelect name="depositAccountId" defaultValue={depositAccounts[0]?.id}>
                  {depositAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.code} &mdash; {account.name}
                    </option>
                  ))}
                </SearchableSelect>
              </Field>
              <Field label="Method">
                <Select name="method" defaultValue="BANK_TRANSFER">
                  <option value="BANK_TRANSFER">Bank transfer</option>
                  <option value="WISE">Wise</option>
                  <option value="CHECK">Check</option>
                  <option value="CASH">Cash</option>
                  <option value="OTHER">Other</option>
                </Select>
              </Field>
              <Field
                label="Reference"
                hint="Cheque number, transfer reference &mdash; optional."
              >
                <Input name="reference" />
              </Field>
              <Field label="Notes" hint="Optional.">
                <Input name="notes" />
              </Field>
              {payCurrency !== company.baseCurrency ? (
                <Field
                  label={`Rate (1 ${payCurrency} in ${company.baseCurrency})`}
                  hint="The rate on the day the money arrived."
                >
                  <Input name="fxRate" inputMode="decimal" defaultValue="1" />
                </Field>
              ) : null}
            </div>

            <Button type="submit">Record payment</Button>
          </form>
        )}
      </Card>
    </>
  );
}
