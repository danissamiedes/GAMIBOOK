import Link from "next/link";
import { SearchableSelect } from "@/components/search-select";
import { failTo } from "@/lib/fail";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import {
  approveWorkOrder,
  convertWorkOrderToBill,
  deleteDraftWorkOrder,
  deleteWorkOrder,
  voidWorkOrder,
  whyNotDeletableWorkOrder,
} from "@/lib/payables/work-orders";
import { recordBillPayment, reverseBillPayment } from "@/lib/payables/bill-payments";
import { money, parseMoney } from "@/lib/money";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import { ConfigurationError, PostingError } from "@/lib/errors";
import { prepareWorkOrderEmail, sendEmail, stampEmailed } from "@/lib/email/send";
import { dryRun } from "@/lib/email/gmail";
import { withParentNames } from "@/lib/ledger/account-tree";
import { Alert, Button, Card, DataTable, Field, Input, PageHeader, Select } from "@/components/ui";
import { DocumentTasks } from "@/components/document-tasks";

export default async function WorkOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; delete?: string }>;
}) {
  const scope = await sectionScope("CONSULTANTS");
  const { id } = await params;
  const params_ = await searchParams;
  const { error } = params_;

  const workOrder = await prisma.workOrder.findFirst({
    where: { id, ...scope.where },
    include: {
      vendor: true,
      lines: { orderBy: { lineNumber: "asc" } },
      applications: { include: { billPayment: true } },
      bill: {
        select: {
          id: true,
          reference: true,
          status: true,
          amount: true,
          amountPaid: true,
          balanceDue: true,
          currency: true,
        },
      },
    },
  });
  if (!workOrder) notFound();

  const [company, accounts, paymentAccounts, entries] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    prisma.account.findMany({ where: scope.where, select: { parentId: true, id: true, code: true, name: true } }).then((rows) => withParentNames(scope.companyId, rows)),
    prisma.account.findMany({
      where: { ...scope.where, isActive: true, subtype: { in: ["CASH", "CREDIT_CARD"] } },
      orderBy: { code: "asc" },
    }).then((rows) => withParentNames(scope.companyId, rows)),
    prisma.journalEntry.findMany({
      where: { ...scope.where, sourceType: "WORK_ORDER", sourceId: id },
      orderBy: { postedAt: "asc" },
      select: {
        id: true,
        entryNumber: true,
        // The rest is what the delete gate reads.
        postedAt: true,
        date: true,
        createdByUserId: true,
        reversedByEntryId: true,
      },
    }),
  ]);

  // Whether this work order can still be erased outright, asked with the same
  // function the delete itself asks, so the button and the action agree.
  const bankMatchCount = await prisma.bankTransaction.count({
    where: {
      ...scope.where,
      OR: [
        { workOrderId: id },
        ...(entries.length ? [{ matchedJournalEntryId: { in: entries.map((e) => e.id) } }] : []),
      ],
    },
  });
  const deleteRefusal = whyNotDeletableWorkOrder({
    workOrder,
    entry: entries[0] ?? null,
    postings: entries.length,
    bankMatchCount,
    booksClosedThrough: company.booksClosedThrough,
  });
  const pendingDelete = params_.delete === "1" && deleteRefusal === null;
  const accountsById = new Map(accounts.map((account) => [account.id, account]));

  async function approve(formData: FormData) {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    const approvedAt = parseAccountingDate(String(formData.get("approvedAt") || ""));
    try {
      const result = await approveWorkOrder({
        companyId: inner.companyId,
        workOrderId: id,
        approvedAt,
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "work_order.approved",
        entityType: "WorkOrder",
        entityId: id,
        summary: `Approved as ${result.workOrder.workOrderNumber}`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/work-orders/${id}`);
  }

  /**
   * Turn an approved work order into the bill that is actually owed
   * (SPEC §8.1b). Approval is a commitment; this is the moment it reaches
   * accounts payable, and from here on it is the bill that is edited, paid
   * and voided.
   */
  async function convert(formData: FormData) {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    let billId: string;
    try {
      const bill = await convertWorkOrderToBill({
        companyId: inner.companyId,
        workOrderId: id,
        date: parseAccountingDate(String(formData.get("date") || "")),
        userId: inner.userId,
        role: inner.role,
      });
      billId = bill.id;
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "work_order.billed",
        entityType: "WorkOrder",
        entityId: id,
        summary: `Billed as ${bill.reference ?? bill.id}`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      throw thrown;
    }
    redirect(`/expenses/${billId}?billed=1`);
  }

  async function discard() {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    try {
      await deleteDraftWorkOrder(inner.companyId, id);
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      else throw thrown;
    }
    redirect("/work-orders");
  }

  async function erase() {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    try {
      // The service re-checks every rule; this form is not the guard.
      await deleteWorkOrder({ companyId: inner.companyId, workOrderId: id, userId: inner.userId });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      else throw thrown;
    }
    redirect("/work-orders?deleted=1");
  }

  async function makeVoid(formData: FormData) {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    try {
      await voidWorkOrder({
        companyId: inner.companyId,
        workOrderId: id,
        date: parseAccountingDate(String(formData.get("date") || "")) ?? today(),
        userId: inner.userId,
        role: inner.role,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/work-orders/${id}`);
  }

  async function pay(formData: FormData) {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    const amount = parseMoney(String(formData.get("amount") || ""));
    if (!amount) failTo(`/work-orders/${id}`, "Enter the amount paid");
    try {
      await recordBillPayment({
        companyId: inner.companyId,
        vendorId: String(formData.get("vendorId")),
        date: parseAccountingDate(String(formData.get("date") || "")) ?? today(),
        amount: amount!,
        currency: String(formData.get("currency")),
        fxRate: parseMoney(String(formData.get("fxRate") || "1")) ?? 1,
        paymentAccountId: String(formData.get("paymentAccountId")),
        method: String(formData.get("method") || "BANK_TRANSFER") as "BANK_TRANSFER",
        reference: String(formData.get("reference") || "").trim() || null,
        applications: [{ workOrderId: id, amountApplied: amount! }],
        userId: inner.userId,
        role: inner.role,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/work-orders/${id}`);
  }

  async function undoPayment(formData: FormData) {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    try {
      await reverseBillPayment({
        companyId: inner.companyId,
        billPaymentId: String(formData.get("billPaymentId")),
        date: today(),
        userId: inner.userId,
        role: inner.role,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/work-orders/${id}`, thrown.message);
      else throw thrown;
    }
    redirect(`/work-orders/${id}`);
  }

  async function email() {
    "use server";
    const inner = await sectionScope("CONSULTANTS");
    // Building the email renders the PDF and files it in storage, so an
    // unconfigured deployment fails here rather than at the send. Report it:
    // it names the setting, and nothing about it is secret.
    let prepared;
    try {
      prepared = await prepareWorkOrderEmail({
        companyId: inner.companyId,
        workOrderId: id,
      });
    } catch (thrown) {
      if (thrown instanceof ConfigurationError) failTo(`/work-orders/${id}`, thrown.message);
      throw thrown;
    }
    if (prepared.to.length === 0) {
      failTo(`/work-orders/${id}`, prepared.excludedReason ?? "This consultant has no email address on file");
    }
    const result = await sendEmail({
      companyId: inner.companyId,
      email: prepared,
      userId: inner.userId,
    });
    if (result.status === "SENT") {
      await stampEmailed("WorkOrder", id, inner.companyId);
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "work_order.emailed",
        entityType: "WorkOrder",
        entityId: id,
        summary: prepared.to.join(", "),
      });
    } else {
      failTo(`/work-orders/${id}`, result.error ?? "The email failed. See the email log.");
    }
    redirect(`/work-orders/${id}`);
  }

  const isDraft = workOrder.status === "DRAFT";
  const hasLivePayments = workOrder.applications.some(
    (application) => !application.billPayment.reversedAt,
  );
  /**
   * Two kinds of work order live side by side (SPEC §8.1b).
   *
   * `postedOnApproval` marks the ones raised under the old flow, which went
   * straight into accounts payable and are paid as work orders. Everything
   * raised since is a commitment that only reaches A/P when it is billed, so
   * it is the bill — not this page — that takes a payment.
   */
  const legacy = workOrder.postedOnApproval;
  const billed = Boolean(workOrder.bill);
  const billable =
    !legacy && !billed && !workOrder.billedAt && workOrder.status === "APPROVED";
  const isOpen =
    legacy && (workOrder.status === "APPROVED" || workOrder.status === "PARTIALLY_PAID");
  const foreign = workOrder.currency !== company.baseCurrency;

  return (
    <>
      <PageHeader
        title={workOrder.workOrderNumber ? `Work order ${workOrder.workOrderNumber}` : "Draft work order"}
        description={`${workOrder.vendor.name} · ${formatAccountingDate(
          workOrder.issueDate,
        )} · ${workOrder.status.replace("_", " ").toLowerCase()}`}
      />

      {error ? <Alert tone="error">{error}</Alert> : null}

      {pendingDelete ? (
        <Card className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-red-700 dark:text-red-300">
            Delete work order {workOrder.workOrderNumber} for good?
          </h2>
          <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
            The work order, its lines and its journal entry will be removed as if it had never
            been approved. Number {workOrder.workOrderNumber} stays unused. Only the audit trail
            will remember it. To keep the correction on the record instead, void it.
          </p>
          <div className="flex items-center gap-2">
            <form action={erase}>
              <Button variant="danger" type="submit">
                Delete permanently
              </Button>
            </form>
            <Link
              href={`/work-orders/${id}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </div>
        </Card>
      ) : null}
      {isDraft ? (
        <Alert tone="warning">
          A draft. Nothing has posted and it has no number — approving gives it one. Nothing is
          owed until the approved work order is turned into a bill.
        </Alert>
      ) : null}
      {billable ? (
        <Alert tone="info">
          Approved, and nothing is in accounts payable yet. A work order is a commitment; turn it
          into a bill when the work is done and the cost is real.
        </Alert>
      ) : null}
      {workOrder.bill ? (
        <Alert tone="success">
          Billed as{" "}
          <Link className="underline" href={`/expenses/${workOrder.bill.id}`}>
            {workOrder.bill.reference ?? "the bill"}
          </Link>
          . Edit it, pay it, credit it or void it there — this page is now the record of what was
          ordered.
        </Alert>
      ) : null}
      {legacy && !isDraft ? (
        <Alert tone="info">
          Raised under the earlier flow: approving it posted it straight to accounts payable, so
          it is paid here rather than billed.
        </Alert>
      ) : null}

      <div className="mt-4 grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Description</th>
                <th className="py-2">Account</th>
                <th className="py-2 text-right">Qty</th>
                <th className="py-2 text-right">Rate</th>
                <th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {workOrder.lines.map((line) => {
                const account = accountsById.get(line.accountId);
                const negative = money(line.amount).isNegative();
                return (
                  <tr key={line.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2">{line.description}</td>
                    <td className="py-2 text-xs text-slate-500">
                      {account ? `${account.code} ${account.name}` : "—"}
                    </td>
                    <td className="py-2 text-right tabular-nums">{line.quantity.toFixed(2)}</td>
                    <td className="py-2 text-right tabular-nums">{line.rate.toFixed(2)}</td>
                    <td
                      className={`py-2 text-right tabular-nums ${
                        negative ? "text-amber-700 dark:text-amber-300" : ""
                      }`}
                    >
                      {formatMoney(line.amount.toFixed(2), workOrder.currency)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={4} className="py-2 text-right">
                  Net payable
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatMoney(workOrder.total.toFixed(2), workOrder.currency)}
                </td>
              </tr>
              {legacy ? (
                <>
                  <tr>
                    <td colSpan={4} className="py-1 text-right text-slate-500">
                      Paid
                    </td>
                    <td className="py-1 text-right tabular-nums">
                      {formatMoney(workOrder.amountPaid.toFixed(2), workOrder.currency)}
                    </td>
                  </tr>
                  <tr className="font-semibold">
                    <td colSpan={4} className="py-1 text-right">
                      Balance
                    </td>
                    <td className="py-1 text-right tabular-nums">
                      {formatMoney(workOrder.balanceDue.toFixed(2), workOrder.currency)}
                    </td>
                  </tr>
                </>
              ) : workOrder.bill ? (
                <tr>
                  <td colSpan={4} className="py-1 text-right text-slate-500">
                    Outstanding on the bill
                  </td>
                  <td className="py-1 text-right tabular-nums">
                    {formatMoney(workOrder.bill.balanceDue.toFixed(2), workOrder.bill.currency)}
                  </td>
                </tr>
              ) : null}
            </tfoot>
          </DataTable>

          {foreign ? (
            <p className="mt-4 text-xs text-slate-500">
              Booked at {workOrder.fxRate.toFixed(4)} {company.baseCurrency} per{" "}
              {workOrder.currency} —{" "}
              {formatMoney(workOrder.baseTotal.toFixed(2), company.baseCurrency)} in the ledger.
              Payments relieve A/P at this rate; the difference is realized FX.
            </p>
          ) : null}

          {workOrder.applications.length > 0 ? (
            <>
              <h2 className="mt-6 mb-2 text-sm font-semibold">Payments</h2>
              <DataTable>
                <tbody>
                  {workOrder.applications.map((application) => (
                    <tr key={application.id} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2">{formatAccountingDate(application.billPayment.date)}</td>
                      <td className="py-2 text-slate-500">
                        {application.billPayment.method.replace("_", " ").toLowerCase()}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {formatMoney(application.amountApplied.toFixed(2), workOrder.currency)}
                      </td>
                      <td className="py-2 text-right">
                        {application.billPayment.reversedAt ? (
                          <span className="text-xs text-slate-400">reversed</span>
                        ) : (
                          <form action={undoPayment}>
                            <input type="hidden" name="billPaymentId" value={application.billPaymentId} />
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
            link={{ workOrderId: id }}
            back={`/work-orders/${id}`}
            title={`Task on ${workOrder.workOrderNumber ?? "work order"}`}
          />
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Document</h2>
            <div className="space-y-3">
              <a
                href={`/documents/work-order/${workOrder.id}?refresh=1`}
                target="_blank"
                rel="noreferrer"
              >
                <Button variant="secondary" className="w-full" type="button">
                  Download PDF
                </Button>
              </a>
              <form action={email}>
                <Button type="submit" variant="secondary" className="w-full">
                  {workOrder.lastEmailedAt ? "Resend to consultant" : "Email to consultant"}
                </Button>
              </form>
              <p className="text-xs text-slate-500">
                Emailing is independent of approval — sending a draft posts nothing.
                {dryRun() ? " Dry run is on; nothing actually leaves this machine." : ""}
              </p>
            </div>
          </Card>

          {billable ? (
            <Card>
              <h2 className="mb-3 text-sm font-semibold">Convert to bill</h2>
              <form action={convert} className="space-y-3">
                <Field label="Bill date">
                  <Input
                    type="date"
                    name="date"
                    defaultValue={isoDate(workOrder.approvedAt ?? workOrder.issueDate)}
                  />
                </Field>
                <Button type="submit" className="w-full">
                  Convert to bill
                </Button>
              </form>
              <p className="mt-3 text-xs text-slate-500">
                Posts the work order&apos;s own lines to their own accounts and puts{" "}
                {formatMoney(workOrder.total.toFixed(2), workOrder.currency)} into accounts
                payable. The bill carries this work order&apos;s number as its reference.
              </p>
            </Card>
          ) : null}

          <Card>
            <h2 className="mb-3 text-sm font-semibold">Actions</h2>
              {workOrder.status !== "VOID" && !hasLivePayments && !billed ? (
                <Link
                  href={`/work-orders/${workOrder.id}/edit`}
                  className="mb-3 flex h-9 w-full items-center justify-center rounded-md border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Edit work order
                </Link>
              ) : null}
            {isDraft ? (
              <div className="space-y-3">
                <form action={approve} className="space-y-2">
                  <Field label="Post the A/P entry on">
                    <Input
                      type="date"
                      name="approvedAt"
                      defaultValue={isoDate(workOrder.issueDate)}
                    />
                  </Field>
                  <Button type="submit" className="w-full">
                    Approve
                  </Button>
                </form>
                <form action={discard}>
                  <Button type="submit" variant="secondary" className="w-full">
                    Discard draft
                  </Button>
                </form>
              </div>
            ) : workOrder.status !== "VOID" && !billed ? (
              <div className="space-y-2">
                <form action={makeVoid} className="space-y-2">
                  <Field label="Void date">
                    <Input type="date" name="date" defaultValue={isoDate(today())} />
                  </Field>
                  <Button type="submit" variant="danger" className="w-full">
                    Void work order
                  </Button>
                </form>
                {deleteRefusal === null ? (
                  // A link, not a submit: deleting is irreversible, so it
                  // takes a second screen saying what will go.
                  <Link
                    href={`/work-orders/${id}?delete=1`}
                    className="flex h-9 w-full items-center justify-center rounded-md text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950"
                  >
                    Delete permanently
                  </Link>
                ) : null}
              </div>
            ) : billed ? (
              <p className="text-sm text-slate-500">
                This work order has been billed. Edit or void it on{" "}
                <Link className="underline" href={`/expenses/${workOrder.bill!.id}`}>
                  the bill
                </Link>
                .
              </p>
            ) : (
              <p className="text-sm text-slate-500">This work order is void.</p>
            )}
          </Card>

          {isOpen ? (
            <Card tone="muted">
              <h2 className="mb-3 text-sm font-semibold">Record a payment</h2>
              <form action={pay} className="space-y-3">
                <input type="hidden" name="vendorId" value={workOrder.vendorId} />
                <input type="hidden" name="currency" value={workOrder.currency} />
                <Field label="Date">
                  <Input type="date" name="date" defaultValue={isoDate(today())} />
                </Field>
                <Field label={`Amount (${workOrder.currency})`}>
                  <Input name="amount" inputMode="decimal" defaultValue={workOrder.balanceDue.toFixed(2)} />
                </Field>
                {foreign ? (
                  <Field label={`Payment rate (${company.baseCurrency} per ${workOrder.currency})`}>
                    <Input name="fxRate" inputMode="decimal" defaultValue={workOrder.fxRate.toFixed(4)} />
                  </Field>
                ) : (
                  <input type="hidden" name="fxRate" value="1" />
                )}
                <Field label="Paid from">
                  <SearchableSelect name="paymentAccountId" defaultValue={paymentAccounts[0]?.id}>
                    {paymentAccounts.map((account) => (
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
                    <option value="CASH">Cash</option>
                    <option value="CHECK">Check</option>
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
