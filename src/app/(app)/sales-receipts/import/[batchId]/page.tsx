import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { isPendingIssue, validateSalesReceiptRows } from "@/lib/imports/sales-receipts";
import {
  salesReceiptColumnFor,
  type SalesReceiptColumnKey,
} from "@/lib/imports/sales-receipt-columns";
import { discardBatch } from "@/lib/imports/work-orders";
import { formatMoney } from "@/lib/currency";
import { formatAccountingDate } from "@/lib/dates";
import { withParentNames } from "@/lib/ledger/account-tree";
import { Alert, Button, Card, DataTable, PageHeader } from "@/components/ui";
import { CommitPanel } from "./commit-panel";
import { groupAccounts, isCodeable } from "@/lib/ledger/coding-accounts";

export const metadata = { title: pageTitle("Check import") };

/** How many rows the table shows before it stops being worth scrolling. */
const PREVIEW_ROWS = 60;

/**
 * What the sheet was understood to say, before anything is recorded
 * (SPEC §8.3).
 *
 * Re-validated on every view rather than read back from the staged rows: an
 * account may have been added, a customer created, a mapping saved since the
 * upload, and the screen that decides whether to post five hundred sales
 * should show what is true now.
 *
 * The expense preview, with the two questions this sheet has instead: which
 * income account each category means, and where the money was deposited —
 * the second asked once for the file, or per word where the sheet has a
 * DEPOSITED TO column of its own.
 */
export default async function SalesReceiptImportPreviewPage({
  params,
}: {
  params: Promise<{ batchId: string }>;
}) {
  const scope = await sectionScope("SALES");
  const { batchId } = await params;

  const batch = await prisma.importBatch.findFirst({
    where: { id: batchId, ...scope.where, kind: "SALES_RECEIPT" },
    include: { rows: { orderBy: { rowNumber: "asc" } } },
  });
  if (!batch) notFound();

  const [company, accounts] = await Promise.all([
    prisma.company.findUniqueOrThrow({
      where: { id: scope.companyId },
      select: { name: true, baseCurrency: true },
    }),
    prisma.account.findMany({
      where: { companyId: scope.companyId, isActive: true },
      orderBy: { code: "asc" },
      select: {
        parentId: true,
        id: true,
        code: true,
        name: true,
        type: true,
        subtype: true,
        systemKey: true,
      },
    }).then((rows) => withParentNames(scope.companyId, rows)),
  ]);

  const validation = await validateSalesReceiptRows({
    companyId: scope.companyId,
    rows: batch.rows.map((row) => ({
      rowNumber: row.rowNumber,
      raw: row.rawJson as Record<string, unknown>,
      values: rawToValues(row.rawJson as Record<string, unknown>),
    })),
  });

  // What the sale is credited to, and where the money landed, are different
  // questions, so the two lists are different. A line takes anything in the
  // chart bar the control accounts — the same offer the receipt form makes,
  // because most lines are a sale but a deposit taken is a liability — while
  // money only arrives in cash or undeposited funds, which is what the manual
  // "Receive payment" screen offers too.
  const codeable = groupAccounts(accounts.filter(isCodeable), "SALE");
  const depositAccounts = accounts.filter(
    (account) => account.subtype === "CASH" || account.subtype === "UNDEPOSITED_FUNDS",
  );
  // A guess, not a decision: a sale paid on the spot is cash nine times in
  // ten, and the select is right there to say otherwise.
  const defaultDeposit =
    depositAccounts.find((account) => /cash/i.test(account.name))?.id ??
    depositAccounts[0]?.id ??
    null;

  const duplicate = await prisma.importBatch.findFirst({
    where: {
      ...scope.where,
      kind: "SALES_RECEIPT",
      fileHash: batch.fileHash,
      status: "COMMITTED",
      id: { not: batch.id },
    },
    orderBy: { uploadedAt: "desc" },
    select: { id: true, uploadedAt: true, createdCount: true },
  });

  async function discard() {
    "use server";
    const inner = await sectionScope("SALES");
    await discardBatch(inner.companyId, batchId);
    redirect("/sales-receipts/import");
  }

  const committed = batch.status === "COMMITTED";

  return (
    <>
      <PageHeader
        title={batch.fileName}
        description={`${batch.sheetName ?? "first sheet"} · ${batch.rowCount} rows · into ${company.name}`}
      />

      {duplicate ? (
        <Alert tone="warning">
          This exact file was already imported on {formatAccountingDate(duplicate.uploadedAt)} and
          recorded {duplicate.createdCount} sales. Importing it again records them twice.
        </Alert>
      ) : null}

      {committed ? (
        <Alert tone="success">
          Imported — {batch.createdCount} sales recorded
          {batch.skippedCount > 0 ? `, ${batch.skippedCount} rows left behind` : ""}.
        </Alert>
      ) : null}

      {!committed && codeable.length === 0 ? (
        <Alert tone="error">
          This book has no accounts to credit these sales to. Add one
          on <Link className="underline" href="/accounts">Chart of accounts</Link> first.
        </Alert>
      ) : null}
      {!committed && depositAccounts.length === 0 ? (
        <Alert tone="error">
          This book has no cash or undeposited funds account, so there is nowhere to put the money.
          Add one on <Link className="underline" href="/accounts">Chart of accounts</Link> first.
        </Alert>
      ) : null}

      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">Ready</p>
          <p className="text-2xl font-bold tabular-nums">{validation.mappableCount}</p>
          {validation.mappableCount > validation.validCount ? (
            <p className="mt-0.5 text-xs text-slate-500">once the questions below are answered</p>
          ) : null}
        </Card>
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">With problems</p>
          <p className="text-2xl font-bold tabular-nums">{validation.errorCount}</p>
        </Card>
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">New customers</p>
          <p className="text-2xl font-bold tabular-nums">{validation.newCustomers.length}</p>
        </Card>
        <Card tone="muted">
          <p className="text-xs uppercase tracking-wide text-slate-500">Total received</p>
          <p className="text-2xl font-bold tabular-nums">
            {formatMoney(validation.total.toFixed(2), company.baseCurrency)}
          </p>
        </Card>
      </div>

      {!committed ? (
        <Card className="mb-6">
          <CommitPanel
            batchId={batch.id}
            categories={validation.categories.map((entry) => ({
              category: entry.category,
              rowCount: entry.rowCount,
              accountId: entry.accountId,
            }))}
            accounts={codeable}
            depositAccounts={depositAccounts.map((account) => ({
              id: account.id,
              code: account.code,
              name: account.name,
            }))}
            depositCategories={validation.depositCategories.map((entry) => ({
              category: entry.category,
              rowCount: entry.rowCount,
              accountId: entry.accountId,
            }))}
            blankDepositCount={validation.blankDepositCount}
            defaultDepositAccountId={defaultDeposit}
            newCustomers={validation.newCustomers}
            importableCount={validation.mappableCount}
            errorCount={validation.errorCount}
            currency={company.baseCurrency}
            total={validation.total.toFixed(2)}
          />
        </Card>
      ) : null}

      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">
            The rows{validation.rows.length > PREVIEW_ROWS ? ` — first ${PREVIEW_ROWS}` : ""}
          </h2>
          <div className="flex gap-3 text-sm">
            {validation.errorCount > 0 ? (
              <Link href={`/sales-receipts/import/${batch.id}/rejects`} className="underline">
                Download the {validation.errorCount} problem rows
              </Link>
            ) : null}
            {!committed ? (
              <form action={discard}>
                <Button type="submit" variant="ghost">
                  Discard this batch
                </Button>
              </form>
            ) : null}
          </div>
        </div>

        <DataTable>
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="pb-2">Row</th>
              <th className="pb-2">Date</th>
              <th className="pb-2">Receipt</th>
              <th className="pb-2">Customer</th>
              <th className="pb-2">Description</th>
              <th className="pb-2 text-right">Amount</th>
              <th className="pb-2">Deposited to</th>
              <th className="pb-2">Category → income account</th>
            </tr>
          </thead>
          <tbody>
            {validation.rows.slice(0, PREVIEW_ROWS).map((row) => {
              const errors = row.issues.filter((issue) => issue.severity === "error");
              // A category nobody has mapped yet is a question, not a fault:
              // the row only reads as broken when answering it will not save
              // it.
              const broken = errors.some((issue) => !isPendingIssue(issue));
              const warnings = row.issues.filter((issue) => issue.severity === "warning");
              return (
                <tr
                  key={row.rowNumber}
                  className={`border-b border-slate-100 align-top dark:border-slate-800/60 ${
                    broken ? "bg-red-50/60 dark:bg-red-950/20" : ""
                  }`}
                >
                  <td className="py-2 pr-2 text-xs tabular-nums text-slate-500">{row.rowNumber}</td>
                  <td className="py-2 pr-2 whitespace-nowrap text-sm">
                    {row.planned
                      ? formatAccountingDate(row.planned.date)
                      : String(row.values.date ?? "")}
                  </td>
                  <td className="py-2 pr-2 text-sm tabular-nums">{String(row.values.num ?? "")}</td>
                  <td className="py-2 pr-2 text-sm">
                    {String(row.values.customer ?? "")}
                    {row.planned?.customerIsNew ? (
                      <span className="block text-xs text-slate-500">new customer</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-2 text-sm">{String(row.values.description ?? "")}</td>
                  <td className="py-2 pr-2 text-right tabular-nums text-sm">
                    {row.planned
                      ? formatMoney(row.planned.amount.toFixed(2), company.baseCurrency)
                      : String(row.values.amount ?? "")}
                  </td>
                  <td className="py-2 pr-2 text-sm">
                    {row.values.depositAccount ? (
                      <>
                        {String(row.values.depositAccount)}
                        {row.planned?.depositAccountLabel ? (
                          <span className="block text-xs text-slate-500">
                            → {row.planned.depositAccountLabel}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-xs text-slate-500">as chosen above</span>
                    )}
                  </td>
                  <td className="py-2 text-sm">
                    {String(row.values.account ?? "")}
                    {row.planned?.accountLabel ? (
                      <span className="block text-xs text-slate-500">
                        → {row.planned.accountLabel}
                      </span>
                    ) : null}
                    {errors.map((issue, index) => (
                      <span
                        key={`error-${index}`}
                        className={`mt-0.5 block text-xs ${
                          isPendingIssue(issue)
                            ? "text-amber-700 dark:text-amber-400"
                            : "text-red-700 dark:text-red-400"
                        }`}
                      >
                        {issue.message}
                      </span>
                    ))}
                    {warnings.map((issue, index) => (
                      <span
                        key={`warning-${index}`}
                        className="mt-0.5 block text-xs text-amber-700 dark:text-amber-400"
                      >
                        {issue.message}
                      </span>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      </Card>
    </>
  );
}

/** The sheet's headers back into column values. */
function rawToValues(raw: Record<string, unknown>) {
  const values: Partial<Record<SalesReceiptColumnKey, unknown>> = {};
  for (const [header, value] of Object.entries(raw)) {
    const column = salesReceiptColumnFor(header);
    if (column && values[column.key] === undefined) values[column.key] = value;
  }
  return values;
}
