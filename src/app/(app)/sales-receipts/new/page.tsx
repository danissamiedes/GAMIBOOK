import { pageTitle } from "@/lib/brand";
import { invoiceToCopy } from "../../invoices/copy-source";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { recordSalesReceipt } from "@/lib/sales-receipts/record";
import { money, sum } from "@/lib/money";
import { isoDate, parseAccountingDate, today } from "@/lib/dates";
import { PostingError } from "@/lib/errors";
import { failTo } from "@/lib/fail";
import { withParentNames } from "@/lib/ledger/account-tree";
import { codingAccounts, firstCodingAccount } from "@/lib/ledger/coding-accounts";
import { accountLinesFromForm } from "@/lib/ledger/line-form";
import { activeClasses } from "@/lib/classes/classes";
import { CodingLineEditor } from "@/components/coding-line-editor";
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
} from "@/components/ui";
import { PartyQuickAdd } from "@/components/party-quick-add";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";

export const metadata = { title: pageTitle("Record a sales receipt") };

/**
 * One sale paid on the spot, typed in rather than imported (SPEC §8.3).
 *
 * The same posting the spreadsheet import performs row by row, through the
 * same `recordSalesReceipt`: an invoice issued and settled on the day of the
 * sale. Nothing is ever receivable, so the form asks for no due date and no
 * terms — what it needs is who paid, for what, how much, and where the money
 * went.
 */
export default async function NewSalesReceiptPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; customerId?: string; copy?: string }>;
}) {
  const scope = await sectionScope("SALES");
  const params = await searchParams;
  const copied = params.copy ? await invoiceToCopy(scope.companyId, params.copy) : null;

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { baseCurrency: true },
  });
  const [customers, accounts, depositAccounts, classes] = await Promise.all([
    prisma.customer.findMany({
      where: { ...scope.where, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    // The whole chart, income first: most lines are a sale, but a deposit
    // taken is a liability and a recharged cost is not income either.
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
    activeClasses(scope.companyId),
  ]);

  if (customers.length === 0 || accounts.length === 0 || depositAccounts.length === 0) {
    return (
      <>
        <PageHeader title="Record a sales receipt" />
        <EmptyState
          title="Not quite ready"
          action={
            customers.length === 0
              ? { href: "/customers/new", label: "Add a customer" }
              : { href: "/accounts", label: "Chart of accounts" }
          }
        >
          A sales receipt needs a customer, an income account for what was sold,
          and an account the money went into.
        </EmptyState>
      </>
    );
  }

  async function create(formData: FormData) {
    "use server";
    const inner = await sectionScope("SALES");
    const back = "/sales-receipts/new";

    const customerId = String(formData.get("customerId") || "");
    const lines = accountLinesFromForm(formData);
    if (lines.length === 0) failTo(back, "Enter at least one line");
    const total = sum(lines.map((line) => money(line.amount)));

    let invoiceId: string;
    try {
      // The service re-proves the customer and both accounts against the
      // company; this form is not the guard.
      const receipt = await recordSalesReceipt({
        companyId: inner.companyId,
        customerId,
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
      invoiceId = receipt.invoiceId;
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "salesReceipt.recorded",
        entityType: "Invoice",
        entityId: receipt.invoiceId,
        summary: `${total.toFixed(2)} on ${lines.length} line${lines.length === 1 ? "" : "s"}`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(back, thrown.message);
      throw thrown;
    }

    // The receipt is an invoice, so its own page is where it lives — already
    // numbered, already paid in full.
    redirect(`/invoices/${invoiceId}?receipt=1`);
  }

  return (
    <>
      <PageHeader
        title="Record a sales receipt"
        description="A sale that was paid on the spot. It is recorded as an invoice issued and settled the same day, so it never shows as receivable."
      />
      {params.error ? <Alert tone="error">{params.error}</Alert> : null}
      {copied ? (
        <Alert tone="info">
          Copied from {copied.from}. Nothing is recorded until you save it — check the date and
          the amounts first.
        </Alert>
      ) : null}

      <Card className="mt-4">
        <form action={create} className="space-y-4">
          <input type="hidden" name="currency" value={company.baseCurrency} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Customer">
              <PartyQuickAdd
                name="customerId"
                kind="CUSTOMER"
                options={customers}
                defaultValue={copied?.customerId ?? params.customerId ?? customers[0]?.id}
                noneLabel={null}
                defaultCurrency={company.baseCurrency}
                currencies={SUPPORTED_CURRENCIES}
                newHref="/customers/new"
              />
            </Field>
            <Field label="Date">
              <Input type="date" name="date" defaultValue={isoDate(today())} />
            </Field>
          </div>

          {/* What was sold, a line each: a counter sale is one line and a
              day's takings split between classes and merchandise is two. */}
          <div>
            <p className="mb-1 text-sm font-medium">What was sold</p>
            <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
              These are the lines on the receipt, and the total is what was received. A receipt
              in another currency goes through an invoice and a payment instead, where the rate
              can be stated.
            </p>
            <CodingLineEditor
              accounts={accounts}
              classes={classes}
              currency={company.baseCurrency}
              defaultAccountId={firstCodingAccount(accounts)}
              initialLines={copied?.codingLines}
              descriptionRequired
              descriptionPlaceholder="What was sold"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Deposited to">
              <SearchableSelect name="depositAccountId" defaultValue={depositAccounts[0]?.id}>
                {depositAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} — {account.name}
                  </option>
                ))}
              </SearchableSelect>
            </Field>
            <Field label="Method">
              <Select name="method" defaultValue="CASH">
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="WISE">Wise</option>
                <option value="CHECK">Check</option>
                <option value="OTHER">Other</option>
              </Select>
            </Field>
            <Field label="Receipt number" hint="Optional.">
              <Input name="reference" />
            </Field>
          </div>

          <div className="flex items-center gap-2">
            <Button type="submit">Record receipt</Button>
            <Link
              href="/sales-receipts"
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </Link>
          </div>
        </form>
      </Card>

      <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
        A whole month of them in a spreadsheet?{" "}
        <Link className="underline" href="/sales-receipts/import">
          Import the sheet
        </Link>{" "}
        instead.
      </p>
    </>
  );
}
