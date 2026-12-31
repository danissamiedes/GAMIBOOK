import { pageTitle } from "@/lib/brand";
import { SearchableSelect } from "@/components/search-select";
import { redirect } from "next/navigation";
import { failTo } from "@/lib/fail";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { deleteExpense, whyNotDeletableExpense } from "@/lib/payables/expenses";
import Link from "next/link";
import { recordBillPayment } from "@/lib/payables/bill-payments";
import { money } from "@/lib/money";
import { linkLabel, safeExternalUrl } from "@/lib/links";
import { formatAccountingDate, today } from "@/lib/dates";
import { formatMoney } from "@/lib/currency";
import { PostingError } from "@/lib/errors";
import { withParentNames } from "@/lib/ledger/account-tree";
import { PeriodFields } from "@/components/period-select";
import { pageHref, pageSummary, readPage } from "@/lib/pagination";
import { isoDate } from "@/lib/dates";
import { expenseFilters, filterQuery } from "./filters";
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
import { ListTaskDialog, TaskCell, openTaskCounts } from "@/components/list-tasks";

export const metadata = { title: pageTitle("Expenses and bills") };

/**
 * SPEC §8.2: a direct expense and a bill are two forms sharing one model, not
 * one form with a confusing toggle — a toggle is how a bill gets recorded as
 * already paid.
 */
export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    tab?: string;
    period?: string;
    from?: string;
    to?: string;
    vendorId?: string;
    page?: string;
    size?: string;
    edit?: string;
    saved?: string;
    delete?: string;
    deleted?: string;
    task?: string;
    taskSaved?: string;
    taskError?: string;
  }>;
}) {
  const scope = await sectionScope("VENDORS");
  const params = await searchParams;
  const tab = params.tab === "bill" ? "bill" : "direct";
  const paging = readPage(params);

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  // One tab at a time, and one page of it: the list used to take the hundred
  // most recent of both kinds and then split them, so a busy month of bills
  // could push the direct expenses off a screen that said nothing about it.
  const filters = expenseFilters(params, scope.where, today(), company.fiscalYearStartMonth);

  const [paymentAccounts, vendors, rows, matching] = await Promise.all([
    prisma.account.findMany({
      where: { ...scope.where, isActive: true, subtype: { in: ["CASH", "CREDIT_CARD"] } },
      orderBy: { code: "asc" },
    }).then((accounts) => withParentNames(scope.companyId, accounts)),
    // Every vendor this section may see, not only the ones on this page: the
    // point of the filter is to find the rows that are not in front of you.
    prisma.vendor.findMany({
      where: { ...scope.where, kind: "REGULAR" },
      select: { id: true, name: true, isActive: true },
      orderBy: { name: "asc" },
    }),
    prisma.expense.findMany({
      where: filters.where,
      include: {
        vendor: { select: { name: true } },
        applications: { include: { billPayment: { select: { reversedAt: true } } } },
        receipt: { select: { id: true } },
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      skip: paging.skip,
      take: paging.take,
    }),
    prisma.expense.count({ where: filters.where }),
  ]);
  const expenses = rows;
  const query = filterQuery(params);

  /*
   * Deletability for the whole list, worked out with the same rule the delete
   * enforces so the button and the action never disagree. Two queries for the
   * page rather than two per row, and only for rows that could still qualify —
   * a voided expense is out before anything is looked up.
   */
  const liveIds = expenses.filter((expense) => !expense.voidedAt).map((expense) => expense.id);

  const postings = liveIds.length
    ? await prisma.journalEntry.findMany({
        where: { ...scope.where, sourceType: "EXPENSE" as const, sourceId: { in: liveIds } },
        select: {
          id: true,
          sourceId: true,
          postedAt: true,
          date: true,
          createdByUserId: true,
          reversedByEntryId: true,
        },
      })
    : [];

  // Two postings against one expense means something built on it, and the map
  // below keeps only one — so count them separately and let the count decide.
  const postingCount = new Map<string, number>();
  for (const posting of postings) {
    postingCount.set(posting.sourceId!, (postingCount.get(posting.sourceId!) ?? 0) + 1);
  }
  const postingBySource = new Map(postings.map((posting) => [posting.sourceId!, posting]));

  // An expense has no matched-expense column: a bank line points at its entry.
  const bankMatches = postings.length
    ? await prisma.bankTransaction.findMany({
        where: { ...scope.where, matchedJournalEntryId: { in: postings.map((p) => p.id) } },
        select: { matchedJournalEntryId: true },
      })
    : [];
  const matchedEntries = new Set(bankMatches.map((match) => match.matchedJournalEntryId));

  function deleteRefusal(expense: (typeof expenses)[number]): string | null {
    const entry = postingBySource.get(expense.id) ?? null;
    return whyNotDeletableExpense({
      expense,
      entry,
      postings: postingCount.get(expense.id) ?? 0,
      bankMatchCount: entry && matchedEntries.has(entry.id) ? 1 : 0,
      booksClosedThrough: company.booksClosedThrough,
    });
  }

  const taskCounts = await openTaskCounts(
    scope,
    "expenseId",
    expenses.map((expense) => expense.id),
  );
  // The row whose "Task" link was clicked. Checked against what is on screen so
  // a guessed id cannot open a dialog for another company's expense.
  const taskFor = params.task
    ? (expenses.find((expense) => expense.id === params.task) ?? null)
    : null;

  // The row named by ?delete=, and only if it is genuinely deletable: a stale
  // link or a guessed id gets no confirmation screen.
  const pendingDelete = params.delete
    ? (expenses.find(
        (expense) => expense.id === params.delete && deleteRefusal(expense) === null,
      ) ?? null)
    : null;

  // The row named by ?edit=. Only an unpaid, unvoided one can be edited, and
  // the service checks that again before it changes anything.
  const editable = (expense: (typeof expenses)[number]) =>
    expense.status !== "VOID" &&
    !expense.applications.some((application) => !application.billPayment.reversedAt);


  async function remove(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    const expenseId = String(formData.get("expenseId"));
    const back = `/expenses?tab=${tab}`;
    try {
      // The service re-checks every rule. This form is not the guard — the
      // page that offered it may be minutes stale.
      await deleteExpense({
        companyId: inner.companyId,
        expenseId,
        userId: inner.userId,
      });
    } catch (caught) {
      if (caught instanceof PostingError) failTo(back, caught.message);
      throw caught;
    }
    redirect(`${back}&deleted=1`);
  }

  async function payBill(formData: FormData) {
    "use server";
    const inner = await sectionScope("VENDORS");
    const expenseId = String(formData.get("expenseId"));
    const bill = await prisma.expense.findFirst({ where: { id: expenseId, ...inner.where } });
    if (!bill?.vendorId) redirect("/expenses?tab=bill");

    try {
      await recordBillPayment({
        companyId: inner.companyId,
        vendorId: bill.vendorId,
        date: today(),
        amount: bill.balanceDue,
        currency: bill.currency,
        fxRate: bill.fxRate,
        paymentAccountId: String(formData.get("paymentAccountId")),
        applications: [{ expenseId: bill.id, amountApplied: bill.balanceDue }],
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "bill.paid",
        entityType: "Expense",
        entityId: bill.id,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/expenses?tab=${tab}`, thrown.message);
      else throw thrown;
    }
    redirect("/expenses?tab=bill");
  }

  const summary = pageSummary(paging, matching, tab === "bill" ? "bill" : "expense");
  const vendorName = vendors.find((vendor) => vendor.id === filters.vendorId)?.name ?? null;
  const filtered = filters.period.active || Boolean(filters.vendorId);

  return (
    <>
      <PageHeader
        title="Expenses and bills"
        description="A direct expense is paid as you record it. A bill is owed and cleared later."
      />
      {params.error ? <Alert tone="error">{params.error}</Alert> : null}
      {params.taskError ? (
        <Alert tone="error">{decodeURIComponent(params.taskError)}</Alert>
      ) : null}
      {params.taskSaved ? <Alert tone="success">Task saved.</Alert> : null}
      {taskFor ? (
        <ListTaskDialog
          scope={scope}
          field="expenseId"
          documentId={taskFor.id}
          back={`/expenses?tab=${tab}`}
          title={`Task on ${taskFor.description}`}
        />
      ) : null}
      {params.saved ? (
        <Alert tone="success">
          Saved. The original entry was reversed and the corrected one posted in
          its place.
        </Alert>
      ) : null}
      {params.deleted ? (
        <Alert tone="success">
          Deleted. What it was is kept in the audit trail, and its journal entry
          number stays unused.
        </Alert>
      ) : null}

      {pendingDelete ? (
        <Card className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-red-700 dark:text-red-300">
            Delete this {pendingDelete.kind === "BILL" ? "bill" : "expense"} for good?
          </h2>
          <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
            {formatMoney(pendingDelete.amount.toFixed(2), pendingDelete.currency)} —{" "}
            {pendingDelete.description} on {formatAccountingDate(pendingDelete.date)}, and its
            journal entry, will be removed as if it had never been recorded.{" "}
            {pendingDelete.receipt
              ? "The receipt photo goes back to the inbox. "
              : ""}
            Only the audit trail will remember it. To keep the correction on the record
            instead, edit it — that reverses and reposts.
          </p>
          <div className="flex items-center gap-2">
            <form action={remove}>
              <input type="hidden" name="expenseId" value={pendingDelete.id} />
              <Button variant="danger" type="submit">
                Delete permanently
              </Button>
            </form>
            <Link
              href={`/expenses?tab=${tab}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </div>
        </Card>
      ) : null}

      <div className="mb-4 flex gap-2">
        <Link href={`/expenses?${filterQuery({ ...params, tab: "direct" })}`}>
          <Button variant={tab === "direct" ? "primary" : "secondary"}>Direct expenses</Button>
        </Link>
        <Link href={`/expenses?${filterQuery({ ...params, tab: "bill" })}`}>
          <Button variant={tab === "bill" ? "primary" : "secondary"}>Bills</Button>
        </Link>
        <Link href={`/expenses/new?tab=${tab}`} className="ml-auto">
          <Button>{tab === "bill" ? "Record a bill" : "Record an expense"}</Button>
        </Link>
        <Link href="/expenses/import">
          <Button variant="secondary">Import from spreadsheet</Button>
        </Link>
        {/* The spreadsheet is what is on the screen, filters and all. */}
        <a href={`/expenses/export?${query}`}>
          <Button variant="secondary">Export to Excel</Button>
        </a>
      </div>

      <Card className="mb-4">
        {/* A GET form, so the filters are in the address and a narrowed list
            is a link somebody can send. */}
        <form className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="tab" value={tab} />
          {/* Keyed on what it is showing: these fields are uncontrolled, and
              the client router keeps a component mounted across a navigation
              it thinks is the same screen. */}
          <PeriodFields
            key={`${filters.period.key}-${filters.period.from?.getTime() ?? ""}-${
              filters.period.to?.getTime() ?? ""
            }`}
            value={filters.period.key}
            from={filters.period.from ? isoDate(filters.period.from) : ""}
            to={filters.period.to ? isoDate(filters.period.to) : ""}
          />
          <Field label="Vendor">
            <SearchableSelect
              key={filters.vendorId || "all"}
              name="vendorId"
              defaultValue={filters.vendorId}
              className="w-56"
            >
              <option value="">All vendors</option>
              {vendors.map((vendor) => (
                <option key={vendor.id} value={vendor.id}>
                  {vendor.name}
                  {vendor.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Button type="submit">Apply</Button>
          {filtered ? (
            <Link
              href={`/expenses?tab=${tab}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </Card>

      <Card>
          {rows.length === 0 ? (
            filtered ? (
              <EmptyState title="Nothing matches those filters">
                {filters.period.label} · {vendorName ?? "All vendors"}. Widen the
                dates or choose another vendor — Clear puts the whole list back.
              </EmptyState>
            ) : (
            <EmptyState title={tab === "bill" ? "No bills recorded" : "No direct expenses recorded"}>
              {tab === "bill"
                ? "A bill is something you owe and will pay later, so it sits in accounts payable until you do. Record the first one with the button above."
                : "A direct expense is paid as you record it — no payable, one entry. Use a bill instead when the money leaves later."}
            </EmptyState>
            )
          ) : (
            <DataTable>
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th className="py-2">Date</th>
                  <th className="py-2">Reference</th>
                  <th className="py-2">Vendor</th>
                  <th className="py-2">Description</th>
                  <th className="py-2 pr-4 text-right">Amount</th>
                  {/* Kept on bills only: without it the list cannot say what is
                      still owed, which is the reason to look at it. */}
                  {tab === "bill" ? <th className="py-2 pr-4 text-right">Balance</th> : null}
                  <th className="py-2">File link</th>
                  <th />
                  {tab === "bill" ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((expense) => (
                  <tr key={expense.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2">{formatAccountingDate(expense.date)}</td>
                    <td className="py-2">
                      <Link
                        href={`/expenses/${expense.id}`}
                        className="underline decoration-dotted underline-offset-2"
                      >
                        {expense.reference ?? "open"}
                      </Link>
                    </td>
                    <td className="py-2 text-slate-500">{expense.vendor?.name ?? "—"}</td>
                    <td className="py-2">{expense.description}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">
                      {formatMoney(expense.amount.toFixed(2), expense.currency)}
                    </td>
                    {tab === "bill" ? (
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {formatMoney(expense.balanceDue.toFixed(2), expense.currency)}
                      </td>
                    ) : null}
                    <td className="py-2 text-xs">
                      {safeExternalUrl(expense.receiptUrl) ? (
                        <a
                          className="underline"
                          href={safeExternalUrl(expense.receiptUrl)!}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
                          {linkLabel(safeExternalUrl(expense.receiptUrl)!)}
                        </a>
                      ) : expense.receipt ? (
                        <Link
                          className="underline"
                          href={`/receipts/${expense.receipt.id}/image`}
                          target="_blank"
                        >
                          Photo
                        </Link>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      <div className="flex items-center justify-end">
                        <TaskCell
                          href={`/expenses?tab=${tab}&task=${expense.id}`}
                          open={taskCounts.get(expense.id) ?? 0}
                        />
                        {editable(expense) ? (
                          <Link
                            href={`/expenses/${expense.id}/edit`}
                            className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-brand-50 hover:text-brand-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            Edit
                          </Link>
                        ) : null}
                        {deleteRefusal(expense) === null ? (
                          // A link, not a submit: deleting is irreversible, so
                          // it takes a second screen saying what will go.
                          <Link
                            href={`/expenses?tab=${tab}&delete=${expense.id}`}
                            className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950"
                          >
                            Delete
                          </Link>
                        ) : null}
                      </div>
                    </td>
                    {tab === "bill" ? (
                      <td className="py-2 text-right">
                        {money(expense.balanceDue).greaterThan(0) && expense.status !== "VOID" ? (
                          <form action={payBill} className="flex items-center justify-end gap-2">
                            <input type="hidden" name="expenseId" value={expense.id} />
                            <SearchableSelect name="paymentAccountId" className="w-40" defaultValue={paymentAccounts[0]?.id}>
                              {paymentAccounts.map((account) => (
                                <option key={account.id} value={account.id}>
                                  {account.code} — {account.name}
                                </option>
                              ))}
                            </SearchableSelect>
                            <Button variant="secondary" type="submit">
                              Mark paid
                            </Button>
                          </form>
                        ) : (
                          <span className="text-xs text-slate-400">
                            {expense.status.toLowerCase()}
                          </span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
          {rows.length === 0 ? null : (
            <Pagination
              summary={summary}
              previousHref={pageHref("/expenses", params, paging.page - 1)}
              nextHref={pageHref("/expenses", params, paging.page + 1)}
            />
          )}
        </Card>

    </>
  );
}
