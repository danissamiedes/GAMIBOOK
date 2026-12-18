import type { ReceiptStatus } from "@prisma/client";
import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { readerConfigured } from "@/lib/receipts/extract";
import {
  approveReceipt,
  dismissReceipt,
  extractReceipt,
  fileReceiptToDrive,
  restoreReceipt,
  uploadReceipt,
} from "@/lib/receipts/service";
import { suggestCoding } from "@/lib/receipts/suggest";
import { READABLE_TYPES } from "@/lib/receipts/extract";
import { dismissInboxMessage, restoreInboxMessage } from "@/lib/receipts/inbox";
import { money, parseMoney } from "@/lib/money";
import { formatMoney, SUPPORTED_CURRENCIES } from "@/lib/currency";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { ConfigurationError, PostingError } from "@/lib/errors";
import { failTo } from "@/lib/fail";
import { withParentNames } from "@/lib/ledger/account-tree";
import { AccountOptions } from "@/components/account-options";
import { codingAccounts, firstCodingAccount } from "@/lib/ledger/coding-accounts";
import {
  Alert,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
} from "@/components/ui";

export const metadata = { title: pageTitle("Receipt inbox") };

/**
 * Photographs of receipts, waiting to become expenses (SPEC §8.2 extension).
 *
 * Nothing on this screen is in the books. A row here is a picture and a
 * suggestion; approving it is what records an expense and posts it. That
 * separation is the point — a reader that misreads 1,780 as 1,180 costs
 * somebody a correction, not a wrong set of accounts.
 */
export default async function ReceiptsPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    saved?: string;
    show?: string;
    open?: string;
    tab?: string;
    view?: string;
  }>;
}) {
  const scope = await sectionScope("VENDORS");
  // The nav hides this from a bookkeeper; this is what actually stops them.
  // A typed URL has to hit the same wall a missing link implies.
  scope.requireRole("OWNER");
  const params = await searchParams;
  const showDismissed = params.show === "dismissed";
  // Two ways paperwork arrives — photographed, or forwarded by email — and
  // they are different enough to deserve their own list rather than one
  // mixed queue sorted by an accident of how it got here.
  const tab = params.tab === "email" ? "email" : "files";

  // Three states a synced file can be in, and they are the three the user
  // asked for: waiting to be looked at, turned into an expense, set aside.
  // `show=dismissed` still lands on Rejected — it is what the email tab uses
  // and what older links say.
  const view =
    params.view === "accepted"
      ? "accepted"
      : params.view === "rejected" || params.show === "dismissed"
        ? "rejected"
        : "review";
  const statusFilter =
    view === "accepted"
      ? ("APPROVED" as const)
      : view === "rejected"
        ? ("DISMISSED" as const)
        : { in: ["PENDING", "READY"] as ReceiptStatus[] };

  const [company, receipts, vendors, accounts, paymentAccounts] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    prisma.receiptUpload.findMany({
      where: { ...scope.where, status: statusFilter },
      include: {
        uploadedBy: { select: { name: true, email: true } },
        expense: { select: { id: true, reference: true, description: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.vendor.findMany({
      where: { ...scope.where, kind: "REGULAR", isActive: true },
      orderBy: { name: "asc" },
    }),
    codingAccounts(scope.companyId),
    prisma.account.findMany({
      where: { ...scope.where, isActive: true, subtype: { in: ["CASH", "CREDIT_CARD"] } },
      orderBy: { code: "asc" },
    }).then((rows) => withParentNames(scope.companyId, rows)),
  ]);

  const [forwarded, waitingByEmail] = await Promise.all([
    prisma.inboxMessage.findMany({
      where: {
        ...scope.where,
        status: showDismissed ? "DISMISSED" : { in: ["WAITING", "RECORDED"] },
      },
      include: {
        attachments: { orderBy: { createdAt: "asc" } },
        expense: { select: { id: true, kind: true, reference: true, description: true } },
      },
      orderBy: { receivedAt: "desc" },
      take: 100,
    }),
    prisma.inboxMessage.count({ where: { ...scope.where, status: "WAITING" } }),
  ]);

  // The counts on the three view tabs, and the coding suggestions for the rows
  // on screen. Both are needed whichever view is showing, so they go in one
  // pass alongside each other.
  const [counts, suggestions] = await Promise.all([
    prisma.receiptUpload.groupBy({
      by: ["status"],
      where: scope.where,
      _count: { _all: true },
    }),
    suggestCoding(scope.companyId, receipts),
  ]);
  const countOf = (statuses: string[]) =>
    counts
      .filter((row) => statuses.includes(row.status))
      .reduce((total, row) => total + row._count._all, 0);

  // The row being reviewed, and what was suggested for it. Only ever one of
  // the ones waiting: an approved receipt is already an expense and a rejected
  // one is out of the queue, so neither opens a form.
  const open =
    params.open && view === "review"
      ? (receipts.find((r) => r.id === params.open) ?? null)
      : null;
  const openSuggestion = open ? suggestions.get(open.id) : undefined;
  const reads = readerConfigured();
  // Only worth mentioning when reading is on and a photo slipped through
  // unread; with reading off, every photo is "unread" and saying so is noise.
  const pendingCount = reads
    ? receipts.filter((receipt) => receipt.status === "PENDING").length
    : 0;

  async function upload(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    const files = formData.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length === 0) failTo("/receipts", "Choose at least one file");

    let read = 0;
    let toDrive = 0;
    for (const file of files) {
      try {
        const receipt = await uploadReceipt({
          companyId: inner.companyId,
          userId: inner.userId,
          filename: file.name,
          mimeType: file.type,
          bytes: Buffer.from(await file.arrayBuffer()),
        });
        // Read straight away so the queue is useful on arrival. A reader that
        // is not configured must not lose the upload, so this is best-effort.
        try {
          await extractReceipt(inner.companyId, receipt.id);
          read += 1;
        } catch {
          // Left as PENDING; the row offers a Read button.
        }
        // Filed after reading, not before, so the copy in Drive is named with
        // the date and vendor the reader found rather than IMG_4471.jpg.
        // Best-effort on purpose: a book with no Google connection, or a Drive
        // that is briefly unhappy, must not lose the upload. The failure is
        // written onto the row and the nightly sweep tries again.
        const filed = await fileReceiptToDrive(inner.companyId, receipt.id);
        if (filed.driveFileId) toDrive += 1;
      } catch (thrown) {
        if (thrown instanceof PostingError || thrown instanceof ConfigurationError) {
          failTo("/receipts", thrown.message);
        }
        throw thrown;
      }
    }

    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: "receipt.uploaded",
      entityType: "ReceiptUpload",
      summary: `${files.length} file${files.length === 1 ? "" : "s"}, ${read} read, ${toDrive} filed to Drive`,
    });
    redirect("/receipts?saved=1");
  }

  async function read(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    const id = String(formData.get("receiptId") || "");
    try {
      await extractReceipt(inner.companyId, id);
    } catch (thrown) {
      if (thrown instanceof PostingError || thrown instanceof ConfigurationError) {
        failTo("/receipts", thrown.message);
      }
      throw thrown;
    }
    redirect(`/receipts?open=${id}`);
  }

  async function approve(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    const id = String(formData.get("receiptId") || "");
    const back = `/receipts?open=${id}`;
    const kind = String(formData.get("kind")) === "BILL" ? "BILL" : "DIRECT";
    const amount = parseMoney(String(formData.get("amount") || ""));
    if (!amount) failTo(back, "Enter the amount");
    const description = String(formData.get("description") || "").trim();
    if (!description) failTo(back, "Enter a description");

    try {
      await approveReceipt({
        companyId: inner.companyId,
        receiptId: id,
        kind,
        date: parseAccountingDate(String(formData.get("date") || "")) ?? today(),
        amount: amount!,
        currency: String(formData.get("currency") || "").toUpperCase(),
        fxRate: parseMoney(String(formData.get("fxRate") || "1")) ?? 1,
        description,
        expenseAccountId: String(formData.get("expenseAccountId")),
        paymentAccountId: kind === "DIRECT" ? String(formData.get("paymentAccountId")) : null,
        vendorId: String(formData.get("vendorId") || "") || null,
        dueDate: parseAccountingDate(String(formData.get("dueDate") || "")),
        reference: String(formData.get("reference") || "").trim() || null,
        fileUrl: String(formData.get("fileUrl") || "").trim() || null,
        userId: inner.userId,
        role: inner.role,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError || thrown instanceof ConfigurationError) {
        failTo(back, thrown.message);
      }
      throw thrown;
    }
    redirect("/receipts?view=accepted&saved=1");
  }

  async function dismiss(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    const id = String(formData.get("receiptId") || "");
    try {
      await dismissReceipt({
        companyId: inner.companyId,
        receiptId: id,
        reason: String(formData.get("reason") || "").trim() || null,
        userId: inner.userId,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo("/receipts", thrown.message);
      throw thrown;
    }
    redirect("/receipts?view=rejected");
  }

  async function dismissForwarded(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    inner.requireRole("OWNER");
    try {
      await dismissInboxMessage({
        companyId: inner.companyId,
        messageId: String(formData.get("messageId") || ""),
        reason: String(formData.get("reason") || ""),
        userId: inner.userId,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo("/receipts?tab=email", thrown.message);
      throw thrown;
    }
    redirect("/receipts?tab=email");
  }

  async function restoreForwarded(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    inner.requireRole("OWNER");
    await restoreInboxMessage(inner.companyId, String(formData.get("messageId") || ""));
    redirect("/receipts?tab=email&show=dismissed");
  }

  async function restore(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    await restoreReceipt(inner.companyId, String(formData.get("receiptId") || ""));
    redirect("/receipts");
  }

  async function refile(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    inner.requireRole("OWNER");
    const id = String(formData.get("receiptId") || "");
    await fileReceiptToDrive(inner.companyId, id);
    redirect(`/receipts?open=${id}`);
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Receipt inbox"
          description="Paperwork waiting to be entered — uploaded here, or forwarded by email. Each file is read, filed to the company's Drive folder, and waits. Nothing is in the books until you press Record."
        />
        <Link href="/receipts/settings">
          <Button variant="secondary">Bills by email</Button>
        </Link>
      </div>

      <div className="mb-4 flex gap-1 border-b border-slate-200 dark:border-slate-800">
        {[
          { key: "files", label: "Synced files", href: "/receipts" },
          {
            key: "email",
            label: `Forwarded by email${waitingByEmail > 0 ? ` (${waitingByEmail})` : ""}`,
            href: "/receipts?tab=email",
          },
        ].map((entry) => (
          <Link
            key={entry.key}
            href={entry.href}
            aria-current={tab === entry.key ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === entry.key
                ? "border-brand-600 text-brand-700 dark:text-brand-300"
                : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            }`}
          >
            {entry.label}
          </Link>
        ))}
      </div>

      {params.error ? <Alert tone="error">{params.error}</Alert> : null}
      {params.saved ? <Alert tone="success">Done.</Alert> : null}
      {tab === "files" && pendingCount > 0 ? (
        <Alert tone="info">
          {pendingCount} photo{pendingCount === 1 ? " has" : "s have"} not been read yet — use
          Read on the row, or fill the fields in by hand.
        </Alert>
      ) : null}

      {tab === "email" ? (
        <ForwardedList
          rows={forwarded}
          showDismissed={showDismissed}
          inboxAddress={company.inboxAddress}
          dismiss={dismissForwarded}
          restore={restoreForwarded}
        />
      ) : open ? (
      // Reviewing one receipt: the file on the left, the expense it is about
      // to become on the right, on one screen. The list steps aside rather
      // than squeezing a photograph into a third of the width — a figure you
      // cannot read is the whole reason this screen exists.
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        <Card>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="truncate text-sm font-semibold" title={open.filename}>
              {open.filename}
            </h2>
            <div className="flex shrink-0 gap-3 text-xs">
              <Link href={`/receipts/${open.id}/image`} target="_blank" className="underline">
                Full size
              </Link>
              {open.driveViewUrl ? (
                <Link
                  href={open.driveViewUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  Drive
                </Link>
              ) : null}
            </div>
          </div>
          {/* Sticky, so a long form scrolls past a photograph that stays put.
              A PDF goes in a frame because the browser already knows how to
              page through one; an image goes in an img, because a frame round
              a JPEG only adds a scrollbar. */}
          <div className="lg:sticky lg:top-4">
            {open.mimeType === "application/pdf" ? (
              <iframe
                src={`/receipts/${open.id}/image`}
                title={open.filename}
                className="h-[72vh] w-full rounded-md border border-slate-200 bg-white dark:border-slate-800"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/receipts/${open.id}/image`}
                alt={`Receipt: ${open.filename}`}
                className="max-h-[72vh] w-full rounded-md border border-slate-200 bg-white object-contain dark:border-slate-800"
              />
            )}
          </div>
        </Card>

        <Card>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Record this as an expense</h2>
            <Link className="text-xs underline" href="/receipts">
              ← Back to the queue
            </Link>
          </div>
                    {/* What the suggestion is and why, in one sentence, so
                        a wrong one is obvious before it is saved. */}
                    {openSuggestion?.vendorName ? (
                      <p className="mb-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                        Matched to <strong>{openSuggestion.vendorName}</strong>
                        {openSuggestion.match === "contains" ? " (by part of the name)" : ""}
                        {openSuggestion.accountLabel ? (
                          <>
                            , last coded to <strong>{openSuggestion.accountLabel}</strong>
                            {openSuggestion.lastUsedOn
                              ? ` on ${formatAccountingDate(openSuggestion.lastUsedOn)}`
                              : ""}
                            . Change anything below before recording.
                          </>
                        ) : (
                          <>. No direct expense for them yet, so the account is yours to pick.</>
                        )}
                      </p>
                    ) : null}
                    <form action={approve} className="space-y-3">
                      <input type="hidden" name="receiptId" value={open.id} />
                      {/* Two columns, read across: what it is and when,
                          who and when it is due, the reference pair, then
                          the figures, then the currency pair. */}
                      <div className="grid gap-3 xl:grid-cols-2">
                        <Field label="Record as">
                          <Select name="kind" defaultValue="DIRECT">
                            <option value="DIRECT">Direct expense — already paid</option>
                            <option value="BILL">Bill — owed, pay later</option>
                          </Select>
                        </Field>
                        <Field label="Date">
                          <Input
                            type="date"
                            name="date"
                            defaultValue={isoDate(open.readDate ?? today())}
                          />
                        </Field>
                        <Field label="Vendor" hint="Required for a bill.">
                          <Select name="vendorId" defaultValue={openSuggestion?.vendorId ?? ""}>
                            <option value="">None</option>
                            {vendors.map((vendor) => (
                              <option key={vendor.id} value={vendor.id}>
                                {vendor.name}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="Due date" hint="Used for a bill.">
                          <Input type="date" name="dueDate" />
                        </Field>
                        <Field label="Reference">
                          <Input name="reference" />
                        </Field>
                        <Field label="Paid from" hint="Used for a direct expense.">
                          {/* The account this vendor's last direct expense
                              was paid from, falling back to the first cash
                              or card account in the chart. */}
                          <Select
                            name="paymentAccountId"
                            defaultValue={
                              openSuggestion?.paymentAccountId ?? paymentAccounts[0]?.id
                            }
                          >
                            {paymentAccounts.map((account) => (
                              <option key={account.id} value={account.id}>
                                {account.code} — {account.name}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="Description">
                          <Input
                            name="description"
                            required
                            defaultValue={
                              open.readDescription ?? open.readVendorName ?? ""
                            }
                          />
                        </Field>
                        <Field label="Amount">
                          <Input
                            name="amount"
                            inputMode="decimal"
                            required
                            defaultValue={
                              open.readAmount ? money(open.readAmount).toFixed(2) : ""
                            }
                          />
                        </Field>
                        <Field label="Account">
                          <Select
                            name="expenseAccountId"
                            defaultValue={
                              openSuggestion?.expenseAccountId ?? firstCodingAccount(accounts)
                            }
                            required
                          >
                            <AccountOptions groups={accounts} />
                          </Select>
                        </Field>
                        <Field
                          label="File link"
                          hint={
                            open.driveViewUrl
                              ? "The copy filed to this company's Drive folder. It becomes a click-through on the expense."
                              : "Optional. Paste a Google Drive link and it becomes a click-through on the expense."
                          }
                        >
                          <Input
                            name="fileUrl"
                            type="url"
                            inputMode="url"
                            placeholder="https://drive.google.com/…"
                            defaultValue={open.driveViewUrl ?? ""}
                          />
                        </Field>
                        <Field label="Currency">
                          <Select
                            name="currency"
                            defaultValue={open.readCurrency ?? company.baseCurrency}
                          >
                            {SUPPORTED_CURRENCIES.map((currency) => (
                              <option key={currency.code} value={currency.code}>
                                {currency.code}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Field label={`Exchange rate (${company.baseCurrency} per unit)`}>
                          <Input name="fxRate" inputMode="decimal" defaultValue="1" />
                        </Field>
                        {/* Last cell of the right column, so the button
                            lands under the figures it commits rather than
                            under the whole form. */}
                        <div className="flex flex-col items-end xl:col-start-2">
                          <Button type="submit">Record</Button>
                          <p className="mt-1 text-xs text-slate-500">
                            Records the expense and posts it. The file is
                            attached, and the Drive link travels with it.
                          </p>
                        </div>
                      </div>
                    </form>

                    <form action={dismiss} className="mt-3 flex items-end gap-2">
                      <input type="hidden" name="receiptId" value={open.id} />
                      <div className="flex-1">
                        <Field label="Not an expense?">
                          <Input name="reason" placeholder="Reason, optional" />
                        </Field>
                      </div>
                      <Button variant="secondary" type="submit">
                        Reject
                      </Button>
                    </form>

        </Card>
      </div>
      ) : (
      <div className="mt-4 grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          {/* For review, Accepted, Rejected. Counts on each, because the
              useful question on opening this screen is "is there anything to
              do", and a number answers it before the list has been read. */}
          <div className="mb-3 flex flex-wrap gap-1">
            {[
              {
                key: "review",
                label: "For review",
                count: countOf(["PENDING", "READY"]),
                href: "/receipts",
              },
              {
                key: "accepted",
                label: "Accepted",
                count: countOf(["APPROVED"]),
                href: "/receipts?view=accepted",
              },
              {
                key: "rejected",
                label: "Rejected",
                count: countOf(["DISMISSED"]),
                href: "/receipts?view=rejected",
              },
            ].map((entry) => (
              <Link
                key={entry.key}
                href={entry.href}
                aria-current={view === entry.key ? "page" : undefined}
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  view === entry.key
                    ? "bg-brand-100 text-brand-800 dark:bg-brand-900/40 dark:text-brand-200"
                    : "text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {entry.label}
                {entry.count > 0 ? ` (${entry.count})` : ""}
              </Link>
            ))}
          </div>

          {receipts.length === 0 ? (
            <EmptyState
              title={
                view === "accepted"
                  ? "Nothing recorded yet"
                  : view === "rejected"
                    ? "Nothing rejected"
                    : "Nothing to review"
              }
            >
              {view === "accepted"
                ? "Receipts you have pressed Record on show up here, each linked to the expense it became."
                : view === "rejected"
                  ? "Receipts you set aside show up here. Nothing is deleted, and anything here can be put back."
                  : "Add files on the right. Each one is read for its date, total, vendor and description, filed to the company's Drive folder, and waits here for you."}
            </EmptyState>
          ) : (
            <ul className="space-y-2">
              {receipts.map((receipt) => {
                const suggestion = suggestions.get(receipt.id);
                const lowConfidence =
                  receipt.readConfidence !== null && money(receipt.readConfidence).lessThan("0.6");
                return (
                  <li
                    key={receipt.id}
                    className="rounded-lg border border-slate-200 dark:border-slate-800"
                  >
                    <div className="flex items-center gap-3 p-3">
                      <div className="flex shrink-0 flex-col gap-0.5 text-xs">
                        <Link
                          href={`/receipts/${receipt.id}/image`}
                          target="_blank"
                          className="underline"
                        >
                          View
                        </Link>
                        {/* The link back to the original in Drive, which is
                            what somebody checking a figure actually opens. */}
                        {receipt.driveViewUrl ? (
                          <Link
                            href={receipt.driveViewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline"
                          >
                            Drive
                          </Link>
                        ) : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm">
                          {receipt.readDescription ?? receipt.filename}
                        </div>
                        <div className="text-xs text-slate-500">
                          {reads || receipt.readAt ? (
                            <>
                              {receipt.readDate
                                ? formatAccountingDate(receipt.readDate)
                                : "date not read"}
                              {" · "}
                              {receipt.readAmount
                                ? formatMoney(
                                    money(receipt.readAmount).toFixed(2),
                                    receipt.readCurrency ?? company.baseCurrency,
                                  )
                                : "amount not read"}
                              {receipt.readVendorName ? ` · ${receipt.readVendorName}` : ""}
                            </>
                          ) : (
                            <>
                              added {formatAccountingDate(receipt.createdAt)}
                              {receipt.uploadedBy?.name ? ` by ${receipt.uploadedBy.name}` : ""}
                            </>
                          )}
                        </div>
                        {receipt.readError ? (
                          <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                            {receipt.readError}
                          </div>
                        ) : null}
                        {/* Said out loud rather than shown as a missing link:
                            a book whose Google connection has lapsed should
                            know that, not wonder where the Drive link went. */}
                        {receipt.driveError && !receipt.driveFileId ? (
                          <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                            Not filed to Drive — {receipt.driveError}
                          </div>
                        ) : null}
                        {/* The suggestion, in the list, so a queue of twenty
                            can be scanned for the odd one out before any of
                            them is opened. */}
                        {view === "review" && suggestion?.accountLabel ? (
                          <div className="mt-1 text-xs text-slate-500">
                            Suggested: {suggestion.vendorName} → {suggestion.accountLabel}
                          </div>
                        ) : null}
                        {view === "accepted" && receipt.expense ? (
                          <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
                            Recorded as {receipt.expense.reference ?? receipt.expense.description}
                          </div>
                        ) : null}
                        {view === "rejected" && receipt.dismissedReason ? (
                          <div className="mt-1 text-xs text-slate-500">
                            Rejected — {receipt.dismissedReason}
                          </div>
                        ) : null}
                        {lowConfidence && !receipt.readError ? (
                          <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                            Read with low confidence — check every figure.
                          </div>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {view === "accepted" ? (
                          receipt.expense ? (
                            <Link
                              href={`/expenses/${receipt.expense.id}`}
                              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-brand-50 hover:text-brand-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              Open the expense
                            </Link>
                          ) : null
                        ) : view === "rejected" ? (
                          <form action={restore}>
                            <input type="hidden" name="receiptId" value={receipt.id} />
                            <Button variant="ghost" type="submit">
                              Put back
                            </Button>
                          </form>
                        ) : (
                          <>
                            {reads && receipt.status === "PENDING" ? (
                              <form action={read}>
                                <input type="hidden" name="receiptId" value={receipt.id} />
                                <Button variant="ghost" type="submit">
                                  Read
                                </Button>
                              </form>
                            ) : null}
                            {/* Filing failed and nobody should have to wait
                                for tonight's sweep to try again. */}
                            {receipt.driveError && !receipt.driveFileId ? (
                              <form action={refile}>
                                <input type="hidden" name="receiptId" value={receipt.id} />
                                <Button variant="ghost" type="submit">
                                  File to Drive
                                </Button>
                              </form>
                            ) : null}
                            <Link
                              href={`/receipts?open=${receipt.id}`}
                              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-brand-50 hover:text-brand-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              Review
                            </Link>
                          </>
                        )}
                      </div>
                    </div>

                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card tone="muted">
          <h2 className="mb-3 text-sm font-semibold">Add receipts</h2>
          <form action={upload} className="space-y-4">
            <Field
              label="Receipt files"
              hint="Photos or PDFs, several at once. On a phone the file picker still offers the camera."
            >
              {/* `capture` is deliberately not set: it pushes some phones
                  straight into the camera, which would make a PDF
                  unchoosable on the device most likely to hold one. */}
              <Input
                type="file"
                name="photos"
                accept={READABLE_TYPES.join(",")}
                multiple
                required
              />
            </Field>
            <Button type="submit">Upload</Button>
          </form>
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            {reads ? (
              <>
                Each file is read for its date, total, vendor and description,
                then filed to this company&apos;s Google Drive folder. What it
                reads is a suggestion — the figures you record are the ones
                that reach the books.
              </>
            ) : (
              <>
                Reading receipts automatically is off. Files are stored,
                filed to Drive and listed here; type the date, amount and
                description in yourself.
                Set ANTHROPIC_API_KEY in the deployment to turn reading on — it
                applies to new uploads, and nothing else changes.
              </>
            )}
          </p>
        </Card>
      </div>
      )}
    </>
  );
}

type ForwardedRow = {
  id: string;
  receivedAt: Date;
  subject: string;
  fromAddress: string;
  deliveredTo: string | null;
  snippet: string | null;
  status: "WAITING" | "RECORDED" | "DISMISSED";
  dismissedReason: string | null;
  attachments: {
    id: string;
    filename: string;
    viewUrl: string | null;
    uploadError: string | null;
  }[];
  expense: { id: string; kind: string; reference: string | null; description: string } | null;
};

/**
 * Bills that arrived by email (SPEC §8.2 extension).
 *
 * A table rather than the card list the photos use, because every row here
 * answers the same four questions — when it came, what it says it is, where
 * the file is, and what you are going to do about it — and a table is how
 * you read forty of those.
 *
 * The two buttons are links into the ordinary expense screens rather than a
 * form of their own. A bill entered from a forwarded email is an ordinary
 * bill: it should be checked, coded and posted by the same screen as every
 * other, with the subject and the Drive link carried over as a starting
 * point.
 */
function ForwardedList({
  rows,
  showDismissed,
  inboxAddress,
  dismiss,
  restore,
}: {
  rows: ForwardedRow[];
  showDismissed: boolean;
  inboxAddress: string | null;
  dismiss: (formData: FormData) => Promise<void>;
  restore: (formData: FormData) => Promise<void>;
}) {
  const record = (row: ForwardedRow, kind: "direct" | "bill") => {
    const query = new URLSearchParams({ inbox: row.id });
    if (kind === "bill") query.set("tab", "bill");
    return `/expenses/new?${query.toString()}`;
  };

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{showDismissed ? "Dismissed" : "Waiting"}</h2>
        <Link
          className="text-xs underline"
          href={showDismissed ? "/receipts?tab=email" : "/receipts?tab=email&show=dismissed"}
        >
          {showDismissed ? "Back to the queue" : "Show dismissed"}
        </Link>
      </div>

      {!inboxAddress ? (
        <Alert tone="info">
          This book has no forwarding address yet, so nothing can arrive. Set
          one under{" "}
          <Link className="underline" href="/receipts/settings">
            Bills by email
          </Link>
          .
        </Alert>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState title={showDismissed ? "Nothing dismissed" : "Nothing forwarded yet"}>
          {showDismissed
            ? "Messages you set aside show up here, and can be put back."
            : inboxAddress
              ? `Forward a bill to ${inboxAddress} and it will appear here within the hour, with its attachments filed in Drive.`
              : "Once this book has an address, anything forwarded to it lands here."}
        </EmptyState>
      ) : (
        <DataTable>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
              <th className="py-2">Forwarded</th>
              <th className="py-2">Subject</th>
              <th className="py-2">File</th>
              <th className="py-2 text-right">Record as</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-slate-100 align-top dark:border-slate-800/60">
                <td className="whitespace-nowrap py-2 text-sm">
                  {formatAccountingDate(row.receivedAt)}
                </td>
                <td className="py-2 text-sm">
                  <div className="font-medium">{row.subject}</div>
                  <div className="text-xs text-slate-500">
                    {row.fromAddress}
                    {row.deliveredTo ? ` · to ${row.deliveredTo}` : ""}
                  </div>
                  {row.snippet ? (
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{row.snippet}</p>
                  ) : null}
                  {row.dismissedReason ? (
                    <p className="mt-0.5 text-xs text-slate-500">
                      Dismissed: {row.dismissedReason}
                    </p>
                  ) : null}
                </td>
                <td className="py-2 text-sm">
                  {row.attachments.length === 0 ? (
                    // Worth saying rather than leaving blank: a bill in the
                    // body of an email is still a bill, and the reader needs
                    // to know there is nothing to open.
                    <span className="text-xs text-slate-400">Nothing attached</span>
                  ) : (
                    <ul className="space-y-0.5">
                      {row.attachments.map((file) => (
                        <li key={file.id}>
                          {file.viewUrl ? (
                            <a
                              className="text-xs underline"
                              href={file.viewUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              {file.filename}
                            </a>
                          ) : (
                            <span
                              className="text-xs text-amber-700 dark:text-amber-400"
                              title={file.uploadError ?? undefined}
                            >
                              {file.filename} — not filed
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="py-2 text-right">
                  {row.status === "RECORDED" && row.expense ? (
                    <Link className="text-sm underline" href={`/expenses/${row.expense.id}`}>
                      {row.expense.kind === "BILL" ? "Bill" : "Expense"}{" "}
                      {row.expense.reference ?? "recorded"}
                    </Link>
                  ) : showDismissed ? (
                    <form action={restore}>
                      <input type="hidden" name="messageId" value={row.id} />
                      <Button variant="ghost" type="submit">
                        Put back
                      </Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <Link href={record(row, "direct")}>
                        <Button variant="secondary" type="button">
                          Direct expense
                        </Button>
                      </Link>
                      <Link href={record(row, "bill")}>
                        <Button type="button">Bill</Button>
                      </Link>
                      <form action={dismiss}>
                        <input type="hidden" name="messageId" value={row.id} />
                        <Button variant="ghost" type="submit">
                          Dismiss
                        </Button>
                      </form>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </Card>
  );
}
