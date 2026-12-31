import Link from "next/link";
import { SearchableSelect } from "@/components/search-select";
import { failTo } from "@/lib/fail";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import {
  deleteDraftInvoice,
  deleteInvoice,
  issueInvoice,
  voidInvoice,
  whyNotDeletableInvoice,
} from "@/lib/invoices/service";
import { recordPayment, reversePayment } from "@/lib/invoices/payments";
import { parseMoney, money } from "@/lib/money";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import { ConfigurationError, PostingError } from "@/lib/errors";
import { prepareInvoiceEmail, sendEmail, stampEmailed } from "@/lib/email/send";
import { dryRun } from "@/lib/email/gmail";
import { withParentNames } from "@/lib/ledger/account-tree";
import { Alert, Button, Card, DataTable, Field, Input, PageHeader, Select } from "@/components/ui";
import { DocumentTasks } from "@/components/document-tasks";

export default async function InvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    error?: string;
    delete?: string;
    void?: string;
    receipt?: string;
    corrected?: string;
  }>;
}) {
  const scope = await sectionScope("SALES");
  const { id } = await params;
  const params_ = await searchParams;
  const { error } = params_;

  const invoice = await prisma.invoice.findFirst({
    where: { id, ...scope.where },
    include: {
      customer: true,
      lines: { orderBy: { lineNumber: "asc" }, include: { taxRate: true } },
      applications: { include: { payment: true } },
    },
  });
  if (!invoice) notFound();

  const [company, depositAccounts, entries] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    prisma.account.findMany({
      where: {
        ...scope.where,
        isActive: true,
        subtype: { in: ["CASH", "UNDEPOSITED_FUNDS"] },
      },
      orderBy: { code: "asc" },
    }).then((rows) => withParentNames(scope.companyId, rows)),
    prisma.journalEntry.findMany({
      where: { ...scope.where, sourceType: "INVOICE", sourceId: id },
      orderBy: { postedAt: "asc" },
      select: {
        id: true,
        entryNumber: true,
        date: true,
        // The rest is what the delete gate reads.
        postedAt: true,
        createdByUserId: true,
        reversedByEntryId: true,
      },
    }),
  ]);

  // Whether this invoice can still be erased outright, asked with the same
  // function the delete itself asks, so the button and the action agree.
  const bankMatchCount = entries.length
    ? await prisma.bankTransaction.count({
        where: { ...scope.where, matchedJournalEntryId: { in: entries.map((e) => e.id) } },
      })
    : 0;
  const deleteRefusal = whyNotDeletableInvoice({
    invoice,
    entry: entries[0] ?? null,
    postings: entries.length,
    bankMatchCount,
    booksClosedThrough: company.booksClosedThrough,
  });
  const pendingDelete = params_.delete === "1" && deleteRefusal === null;

  async function issue() {
    "use server";
    const inner = await sectionScope("SALES");
    try {
      const result = await issueInvoice({
        companyId: inner.companyId,
        invoiceId: id,
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "invoice.issued",
        entityType: "Invoice",
        entityId: id,
        summary: `Issued as ${result.invoice.invoiceNumber}`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/invoices/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/invoices/${id}`);
  }

  async function discard() {
    "use server";
    const inner = await sectionScope("SALES");
    try {
      await deleteDraftInvoice(inner.companyId, id);
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/invoices/${id}`, thrown.message);
      else throw thrown;
    }
    redirect("/invoices");
  }

  async function erase() {
    "use server";
    const inner = await sectionScope("SALES");
    try {
      // The service re-checks every rule; this form is not the guard.
      await deleteInvoice({ companyId: inner.companyId, invoiceId: id, userId: inner.userId });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/invoices/${id}`, thrown.message);
      else throw thrown;
    }
    redirect("/invoices?deleted=1");
  }

  async function makeVoid(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    const date = parseAccountingDate(String(formData.get("date") || "")) ?? today();
    try {
      await voidInvoice({
        companyId: inner.companyId,
        invoiceId: id,
        date,
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "invoice.voided",
        entityType: "Invoice",
        entityId: id,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/invoices/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/invoices/${id}`);
  }

  async function pay(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    const amount = parseMoney(String(formData.get("amount") || ""));
    const date = parseAccountingDate(String(formData.get("date") || "")) ?? today();
    const depositAccountId = String(formData.get("depositAccountId") || "");
    const fxRate = parseMoney(String(formData.get("fxRate") || "1")) ?? 1;
    if (!amount) failTo(`/invoices/${id}`, "Enter the amount received");

    try {
      const result = await recordPayment({
        companyId: inner.companyId,
        customerId: String(formData.get("customerId")),
        date,
        amount: amount!,
        currency: String(formData.get("currency")),
        fxRate,
        depositAccountId,
        method: String(formData.get("method") || "BANK_TRANSFER") as "BANK_TRANSFER",
        reference: String(formData.get("reference") || "").trim() || null,
        applications: [{ invoiceId: id, amountApplied: amount! }],
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "payment.recorded",
        entityType: "Payment",
        entityId: result.payment.id,
        summary: `${amount!.toFixed(2)} against invoice ${id}`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/invoices/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/invoices/${id}`);
  }

  async function undoPayment(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    try {
      await reversePayment({
        companyId: inner.companyId,
        paymentId: String(formData.get("paymentId")),
        date: today(),
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "payment.reversed",
        entityType: "Payment",
        entityId: String(formData.get("paymentId")),
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/invoices/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/invoices/${id}`);
  }

  async function email() {
    "use server";
    const inner = await sectionScope("SALES");
    let prepared;
    try {
      prepared = await prepareInvoiceEmail({ companyId: inner.companyId, invoiceId: id });
    } catch (thrown) {
      if (thrown instanceof ConfigurationError) failTo(`/invoices/${id}`, thrown.message);
      throw thrown;
    }
    if (prepared.to.length === 0) {
      failTo(`/invoices/${id}`, "This customer has no email address on file");
    }
    const result = await sendEmail({
      companyId: inner.companyId,
      email: prepared,
      userId: inner.userId,
    });
    if (result.status === "SENT") {
      // Stamped only on success: a failed send must leave the document
      // showing as not sent (SPEC §10.1).
      await stampEmailed("Invoice", id, inner.companyId);
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "invoice.emailed",
        entityType: "Invoice",
        entityId: id,
        summary: prepared.to.join(", "),
      });
    } else {
      failTo(`/invoices/${id}`, result.error ?? "The email failed. See the email log.");
    }
    redirect(`/invoices/${id}`);
  }

  const isDraft = invoice.status === "DRAFT";
  const isOpen = invoice.status === "ISSUED" || invoice.status === "PARTIALLY_PAID";
  const foreign = invoice.currency !== company.baseCurrency;
  // A receipt is an invoice, but it was recorded somewhere else and that is
  // where somebody came from, so that is where "all of them" goes back to.
  const receipt = invoice.isSalesReceipt;
  const listHref = receipt ? "/sales-receipts" : "/invoices";
  const editHref = receipt
    ? `/sales-receipts/${invoice.id}/edit`
    : `/invoices/${invoice.id}/edit`;
  const voidable = invoice.status !== "VOID" && !isDraft;
  const confirmingVoid = voidable && params_.void === "1";

  return (
    <>
      <PageHeader
        title={invoice.invoiceNumber ? `Invoice ${invoice.invoiceNumber}` : "Draft invoice"}
        description={`${invoice.customer.name} · issued ${formatAccountingDate(
          invoice.issueDate,
        )} · due ${formatAccountingDate(invoice.dueDate)} · ${invoice.status
          .replace("_", " ")
          .toLowerCase()}`}
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <Link href={listHref}>
          <Button variant="ghost">{receipt ? "All sales receipts" : "All invoices"}</Button>
        </Link>
        <Link href={`/customers/${invoice.customerId}`}>
          <Button variant="ghost">{invoice.customer.name}</Button>
        </Link>
        {/* Offered whenever the document is not void, the way a bill's is. A
            payment on it does not hide the button: the edit screen says what
            has to happen first, where a button that silently is not there
            says nothing at all. */}
        {isDraft ? (
          // A draft's two answers — post it, or throw it away — sit with the
          // rest rather than in a panel of their own.
          <>
            <form action={issue} className="ml-auto">
              <Button type="submit">Issue invoice</Button>
            </form>
            <form action={discard}>
              <Button type="submit" variant="secondary">
                Discard draft
              </Button>
            </form>
          </>
        ) : null}
        {/* Drafting, not issuing: a new document filled in from this one,
            dated today and numbered only when it is issued. Offered on a void
            one too, since redoing what was voided is when it is wanted. */}
        <Link
          href={`/${receipt ? "sales-receipts" : "invoices"}/new?copy=${invoice.id}`}
          className={isDraft ? undefined : "ml-auto"}
        >
          <Button variant="secondary">Copy</Button>
        </Link>
        {invoice.status !== "VOID" ? (
          <Link href={editHref}>
            <Button variant="secondary">Edit</Button>
          </Link>
        ) : null}
        {voidable ? (
          <Link href={`/invoices/${invoice.id}?void=1`}>
            <Button variant="secondary">Void</Button>
          </Link>
        ) : null}
        {deleteRefusal === null && !isDraft ? (
          // A link, not a submit: deleting is irreversible, so it takes a
          // second screen saying what will go.
          <Link
            href={`/invoices/${id}?delete=1`}
            className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950"
          >
            Delete permanently
          </Link>
        ) : null}
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {params_.receipt ? (
        <Alert tone="success">
          Sales receipt recorded. It was issued and paid in full on the day of the
          sale, so it never sat in receivables.
        </Alert>
      ) : null}
      {params_.corrected ? (
        <Alert tone="success">
          Corrected. The payment was reversed, the sale posted again as it now
          reads, and the payment recorded against it — all of which stays on the
          ledger beside what it replaced.
        </Alert>
      ) : null}

      {pendingDelete ? (
        <Card className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-red-700 dark:text-red-300">
            Delete invoice {invoice.invoiceNumber} for good?
          </h2>
          <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
            The invoice, its lines and its journal entry will be removed as if it had never been
            issued. Number {invoice.invoiceNumber} stays unused. Only the audit trail will
            remember it. To keep the correction on the record instead, void it.
          </p>
          <div className="flex items-center gap-2">
            <form action={erase}>
              <Button variant="danger" type="submit">
                Delete permanently
              </Button>
            </form>
            <Link
              href={`/invoices/${id}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </div>
        </Card>
      ) : null}
      {confirmingVoid ? (
        <Card className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            Void this {receipt ? "receipt" : "invoice"}?
          </h2>
          <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
            {formatMoney(invoice.total.toFixed(2), invoice.currency)} — {invoice.customer.name}.
            The document stays exactly as it is and a reversing entry is posted against it, so the
            accounts read as though it had never been issued. Nothing is deleted, the number stays
            used, and the reversal shows in the journal.
          </p>
          <form action={makeVoid} className="flex flex-wrap items-end gap-3">
            <Field
              label="Void date"
              hint="Dated to the document, so the month it was in nets to nothing."
            >
              <Input type="date" name="date" defaultValue={isoDate(invoice.issueDate)} />
            </Field>
            <Button variant="danger" type="submit">
              Void it
            </Button>
            <Link
              href={`/invoices/${invoice.id}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </form>
        </Card>
      ) : null}

      {isDraft ? (
        <Alert tone="warning">
          This is a draft. Nothing has posted to the ledger and it has no number yet — issuing does
          both, in one transaction.
        </Alert>
      ) : null}

      <div className="mt-4 grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Description</th>
                <th className="py-2 text-right">Qty</th>
                <th className="py-2 text-right">Rate</th>
                <th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((line) => (
                <tr key={line.id} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className="py-2">{line.description}</td>
                  <td className="py-2 text-right tabular-nums">{line.quantity.toFixed(2)}</td>
                  <td className="py-2 text-right tabular-nums">{line.rate.toFixed(2)}</td>
                  <td className="py-2 text-right tabular-nums">
                    {formatMoney(line.amount.toFixed(2), invoice.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="text-sm">
              <tr>
                <td colSpan={3} className="py-1 text-right text-slate-500">
                  Subtotal
                </td>
                <td className="py-1 text-right tabular-nums">
                  {formatMoney(invoice.subtotal.toFixed(2), invoice.currency)}
                </td>
              </tr>
              {money(invoice.taxTotal).greaterThan(0) ? (
                <tr>
                  <td colSpan={3} className="py-1 text-right text-slate-500">
                    Tax
                  </td>
                  <td className="py-1 text-right tabular-nums">
                    {formatMoney(invoice.taxTotal.toFixed(2), invoice.currency)}
                  </td>
                </tr>
              ) : null}
              <tr className="font-semibold">
                <td colSpan={3} className="py-1 text-right">
                  Total
                </td>
                <td className="py-1 text-right tabular-nums">
                  {formatMoney(invoice.total.toFixed(2), invoice.currency)}
                </td>
              </tr>
              <tr>
                <td colSpan={3} className="py-1 text-right text-slate-500">
                  Paid
                </td>
                <td className="py-1 text-right tabular-nums">
                  {formatMoney(invoice.amountPaid.toFixed(2), invoice.currency)}
                </td>
              </tr>
              <tr className="font-semibold">
                <td colSpan={3} className="py-1 text-right">
                  Balance due
                </td>
                <td className="py-1 text-right tabular-nums">
                  {formatMoney(invoice.balanceDue.toFixed(2), invoice.currency)}
                </td>
              </tr>
            </tfoot>
          </DataTable>

          {foreign ? (
            <p className="mt-4 text-xs text-slate-500">
              Booked at {invoice.fxRate.toFixed(4)} {company.baseCurrency} per {invoice.currency} —{" "}
              {formatMoney(invoice.baseTotal.toFixed(2), company.baseCurrency)} in the ledger.
              Payments relieve A/R at this rate whatever rate they arrive at; the difference is
              realized FX.
            </p>
          ) : null}

          {invoice.applications.length > 0 ? (
            <>
              <h2 className="mt-6 mb-2 text-sm font-semibold">Payments</h2>
              <DataTable>
                <tbody>
                  {invoice.applications.map((application) => (
                    <tr
                      key={application.id}
                      className="border-b border-slate-100 dark:border-slate-800/60"
                    >
                      <td className="py-2">{formatAccountingDate(application.payment.date)}</td>
                      <td className="py-2 text-slate-500">
                        {application.payment.method.replace("_", " ").toLowerCase()}
                        {application.payment.reference ? ` · ${application.payment.reference}` : ""}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {formatMoney(application.amountApplied.toFixed(2), invoice.currency)}
                      </td>
                      <td className="py-2 text-right">
                        {application.payment.reversedAt ? (
                          <span className="text-xs text-slate-400">reversed</span>
                        ) : (
                          <form action={undoPayment}>
                            <input type="hidden" name="paymentId" value={application.paymentId} />
                            <Button variant="ghost" type="submit">
                              Reverse
                            </Button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </>
          ) : null}

          {entries.length > 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              Posted as{" "}
              {entries.map((entry, index) => (
                <span key={entry.id}>
                  {index > 0 ? ", " : ""}
                  <Link className="underline" href={`/journal/${entry.id}`}>
                    entry {entry.entryNumber}
                  </Link>
                </span>
              ))}
              .
            </p>
          ) : null}
        </Card>

        <div className="space-y-6">
          <DocumentTasks
            scope={scope}
            link={{ invoiceId: id }}
            back={`/invoices/${id}`}
            title={`Task on ${invoice.invoiceNumber ?? "invoice"}`}
          />
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Document</h2>
            <div className="space-y-3">
              <a href={`/documents/invoice/${invoice.id}?refresh=1`} target="_blank" rel="noreferrer">
                <Button variant="secondary" className="w-full" type="button">
                  Download PDF
                </Button>
              </a>
              <form action={email}>
                <Button type="submit" variant="secondary" className="w-full">
                  {invoice.lastEmailedAt ? "Resend to customer" : "Email to customer"}
                </Button>
              </form>
              <p className="text-xs text-slate-500">
                {invoice.lastEmailedAt
                  ? `Last sent ${invoice.lastEmailedAt.toISOString().slice(0, 16).replace("T", " ")} UTC.`
                  : "Not sent yet."}
                {isDraft ? " Emailing a draft posts nothing." : ""}
                {dryRun() ? " Dry run is on — nothing actually leaves this machine." : ""}
              </p>
            </div>
          </Card>

          {isOpen ? (
            <Card tone="muted">
              <h2 className="mb-3 text-sm font-semibold">Record a payment</h2>
              <form action={pay} className="space-y-3">
                <input type="hidden" name="customerId" value={invoice.customerId} />
                <input type="hidden" name="currency" value={invoice.currency} />
                <Field label="Date">
                  <Input type="date" name="date" defaultValue={isoDate(today())} />
                </Field>
                <Field label={`Amount (${invoice.currency})`}>
                  <Input
                    name="amount"
                    inputMode="decimal"
                    defaultValue={invoice.balanceDue.toFixed(2)}
                  />
                </Field>
                {foreign ? (
                  <Field
                    label={`Payment rate (${company.baseCurrency} per ${invoice.currency})`}
                    hint="The rate on the day the money arrived — not the invoice's rate."
                  >
                    <Input name="fxRate" inputMode="decimal" defaultValue={invoice.fxRate.toFixed(4)} />
                  </Field>
                ) : (
                  <input type="hidden" name="fxRate" value="1" />
                )}
                <Field label="Deposit to">
                  <SearchableSelect name="depositAccountId" defaultValue={depositAccounts[0]?.id}>
                    {depositAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.code} — {account.name}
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
                <Field label="Reference">
                  <Input name="reference" />
                </Field>
                <Button type="submit" className="w-full">
                  Record payment
                </Button>
              </form>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
