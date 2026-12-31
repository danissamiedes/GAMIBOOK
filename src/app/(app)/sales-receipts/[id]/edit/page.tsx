import { pageTitle } from "@/lib/brand";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { updateSalesReceipt } from "@/lib/sales-receipts/record";
import { money, sum } from "@/lib/money";
import { isoDate, parseAccountingDate, today } from "@/lib/dates";
import { PostingError } from "@/lib/errors";
import { failTo } from "@/lib/fail";
import { withParentNames } from "@/lib/ledger/account-tree";
import { codingAccounts } from "@/lib/ledger/coding-accounts";
import { accountLinesFromForm } from "@/lib/ledger/line-form";
import { classesForDocument } from "@/lib/classes/classes";
import { CodingLineEditor } from "@/components/coding-line-editor";
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
} from "@/components/ui";
import { PartyQuickAdd } from "@/components/party-quick-add";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";

export const metadata = { title: pageTitle("Edit sales receipt") };

/**
 * Correcting a receipt already recorded (SPEC §8.3).
 *
 * Its own screen rather than the invoice editor, because a receipt is two
 * postings and the invoice editor refuses outright once cash is sitting on a
 * document. The same form it was recorded on, seeded with what is there: the
 * payment comes off, the sale is reposted, the payment goes back on, and the
 * receipt keeps its number through all of it.
 */
export default async function EditSalesReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id } = await params;
  const scope = await sectionScope("SALES");
  const { error } = await searchParams;

  const [company, receipt, customers, accounts, depositAccounts] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: scope.companyId },
      select: { baseCurrency: true },
    }),
    prisma.invoice.findFirst({
      where: { id, isSalesReceipt: true, ...scope.where },
      include: {
        lines: { orderBy: { lineNumber: "asc" } },
        applications: {
          select: {
            payment: {
              select: {
                reversedAt: true,
                method: true,
                reference: true,
                depositAccountId: true,
              },
            },
          },
        },
      },
    }),
    prisma.customer.findMany({
      where: { ...scope.where, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    codingAccounts(scope.companyId, "SALE"),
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

  if (!receipt) notFound();

  // A class the receipt already carries stays on offer even once retired, so
  // a correction cannot quietly move a line to Unclassified.
  const classes = await classesForDocument(
    scope.companyId,
    receipt.lines.map((line) => line.classId),
  );

  if (receipt.status === "VOID") {
    return (
      <>
        <PageHeader title={`Receipt ${receipt.invoiceNumber ?? ""}`.trim()} />
        <Alert tone="error">
          A void sales receipt cannot be corrected. Record a new one instead.
        </Alert>
        <div className="mt-4">
          <Link className="underline" href={`/invoices/${receipt.id}`}>
            Back to the receipt
          </Link>
        </div>
      </>
    );
  }

  // What was paid, for the fields that describe the money rather than the
  // sale. A receipt has one payment; a corrected one has its reversed
  // predecessors too, and the live one is the one that still counts.
  const payment =
    receipt.applications.map((application) => application.payment).find((row) => !row.reversedAt) ??
    null;

  async function save(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    const back = `/sales-receipts/${id}/edit`;

    const lines = accountLinesFromForm(formData);
    if (lines.length === 0) failTo(back, "Enter at least one line");
    const total = sum(lines.map((line) => money(line.amount)));

    try {
      // The service re-proves the customer, the accounts and the currency
      // against the company; this form is not the guard.
      await updateSalesReceipt({
        companyId: inner.companyId,
        invoiceId: id,
        customerId: String(formData.get("customerId") || ""),
        date: parseAccountingDate(String(formData.get("date") || "")) ?? today(),
        currency: String(formData.get("currency") || ""),
        lines: lines.map((line) => ({
          description: line.description ?? "",
          amount: line.amount,
          incomeAccountId: line.accountId,
          classId: line.classId,
        })),
        depositAccountId: String(formData.get("depositAccountId") || ""),
        method: String(formData.get("method") || "CASH") as "CASH",
        reference: String(formData.get("reference") || "").trim() || null,
        userId: inner.userId,
        role: inner.role,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "salesReceipt.corrected",
        entityType: "Invoice",
        entityId: id,
        summary: `${total.toFixed(2)} on ${lines.length} line${lines.length === 1 ? "" : "s"}`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(back, thrown.message);
      throw thrown;
    }

    redirect(`/invoices/${id}?corrected=1`);
  }

  return (
    <>
      <PageHeader
        title={`Edit receipt ${receipt.invoiceNumber ?? ""}`.trim()}
        description="The payment comes off, the sale is posted again as corrected, and the payment goes back on. Nothing is deleted and the receipt keeps its number."
      />
      {error ? <Alert tone="error">{error}</Alert> : null}

      <Card className="mt-4">
        <form action={save} className="space-y-4">
          <input type="hidden" name="currency" value={company.baseCurrency} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Customer">
              <PartyQuickAdd
                name="customerId"
                kind="CUSTOMER"
                options={customers}
                defaultValue={receipt.customerId}
                noneLabel={null}
                defaultCurrency={company.baseCurrency}
                currencies={SUPPORTED_CURRENCIES}
                newHref="/customers/new"
              />
            </Field>
            <Field label="Date">
              <Input type="date" name="date" defaultValue={isoDate(receipt.issueDate)} />
            </Field>
          </div>

          <div>
            <p className="mb-1 text-sm font-medium">What was sold</p>
            <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
              These are the lines on the receipt, and the total is what was received.
            </p>
            <CodingLineEditor
              accounts={accounts}
              classes={classes}
              currency={company.baseCurrency}
              initialLines={receipt.lines.map((line) => ({
                description: line.description,
                accountId: line.incomeAccountId,
                amount: money(line.amount).toFixed(2),
                classId: line.classId ?? "",
              }))}
              descriptionRequired
              descriptionPlaceholder="What was sold"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Deposited to">
              <SearchableSelect
                name="depositAccountId"
                defaultValue={payment?.depositAccountId ?? depositAccounts[0]?.id}
              >
                {depositAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} — {account.name}
                  </option>
                ))}
              </SearchableSelect>
            </Field>
            <Field label="Method">
              <Select name="method" defaultValue={payment?.method ?? "CASH"}>
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="WISE">Wise</option>
                <option value="CHECK">Check</option>
                <option value="OTHER">Other</option>
              </Select>
            </Field>
            <Field label="Receipt number" hint="Optional.">
              <Input name="reference" defaultValue={payment?.reference ?? ""} />
            </Field>
          </div>

          <div className="flex items-center gap-2">
            <Button type="submit">Save the correction</Button>
            <Link
              href={`/invoices/${receipt.id}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </div>
        </form>
      </Card>
    </>
  );
}
