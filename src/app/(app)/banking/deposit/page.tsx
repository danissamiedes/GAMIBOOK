import { pageTitle } from "@/lib/brand";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { failTo } from "@/lib/fail";
import { postJournalEntry } from "@/lib/ledger/post";
import { accountLinesFromForm } from "@/lib/ledger/line-form";
import { money, sum } from "@/lib/money";
import { isoDate, parseAccountingDate, today } from "@/lib/dates";
import { PostingError } from "@/lib/errors";
import { codingAccounts, firstCodingAccount } from "@/lib/ledger/coding-accounts";
import { CodingLineEditor } from "@/components/coding-line-editor";
import { activeClasses } from "@/lib/classes/classes";
import { withParentNames } from "@/lib/ledger/account-tree";
import { Alert, Button, Card, Field, Input, PageHeader } from "@/components/ui";

export const metadata = { title: pageTitle("Record a deposit") };

/**
 * Money going into a bank account (SPEC §8.4).
 *
 * The bank statement shows one line for a deposit, so this records one entry:
 * the bank is debited once, and what the money came from is listed a line
 * each. A day's takings banked together with a refund cheque is two lines and
 * one deposit, which is what the statement will show and what reconciling
 * expects to find.
 *
 * It is a general entry, not a document. A sale belongs on a sales receipt or
 * an invoice, where the customer, the item and the tax are recorded — coding
 * takings straight to income from here would lose all of that. What this is
 * for is money arriving that no document covers: a bank refund, interest,
 * capital the owner put in, or the undeposited funds account emptying into
 * the bank where the receipts behind it are already recorded.
 */
export default async function RecordDepositPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const scope = await sectionScope("BANKING");
  const { error } = await searchParams;

  const [company, banks, accounts, classes] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: scope.companyId },
      select: { baseCurrency: true },
    }),
    // Where a deposit can land: a real account money sits in. Not a credit
    // card, which is money owed, and nothing you cannot pay out of again.
    prisma.account
      .findMany({
        where: { ...scope.where, isActive: true, subtype: { in: ["CASH", "UNDEPOSITED_FUNDS"] } },
        orderBy: { code: "asc" },
        select: { parentId: true, id: true, code: true, name: true },
      })
      .then((rows) => withParentNames(scope.companyId, rows)),
    // Grouped income first: most deposits are money the business earned or
    // was given, and the account picker should open where the hand goes.
    codingAccounts(scope.companyId, "SALE"),
    activeClasses(scope.companyId),
  ]);

  async function record(formData: FormData) {
    "use server";
    const inner = await sectionScope("BANKING");
    const back = "/banking/deposit";

    const date = parseAccountingDate(String(formData.get("date") || ""));
    if (!date) failTo(back, "Enter a valid date");

    const bankAccountId = String(formData.get("bankAccountId") || "");
    // Re-proved against the company and the subtype: the form is a
    // convenience, and an id typed into the request is not a permission.
    const bank = await prisma.account.findFirst({
      where: {
        id: bankAccountId,
        ...inner.where,
        isActive: true,
        subtype: { in: ["CASH", "UNDEPOSITED_FUNDS"] },
      },
      select: { id: true, code: true, name: true },
    });
    if (!bank) failTo(back, "Choose the account the money went into");

    const lines = accountLinesFromForm(formData);
    if (lines.length === 0) failTo(back, "Say where the money came from — at least one line");
    if (lines.some((line) => !line.accountId)) failTo(back, "Every line needs an account");
    // Depositing an account into itself is not a deposit; it is a pair of
    // entries that cancel and a reconciliation that will not add up.
    if (lines.some((line) => line.accountId === bank.id)) {
      failTo(back, `A line cannot be ${bank.code} ${bank.name} — that is where the money went`);
    }
    const amounts = lines.map((line) => money(line.amount));
    if (amounts.some((amount) => amount.lessThanOrEqualTo(0))) {
      failTo(back, "Every line needs an amount above zero");
    }
    const total = sum(amounts);

    const reference = String(formData.get("reference") || "").trim() || null;
    const memo =
      String(formData.get("memo") || "").trim() ||
      `Deposit into ${bank.code} ${bank.name}${reference ? ` — ${reference}` : ""}`;

    let entryId = "";
    try {
      const entry = await postJournalEntry({
        companyId: inner.companyId,
        date,
        memo,
        sourceType: "MANUAL",
        userId: inner.userId,
        role: inner.role,
        lines: [
          // One debit for the whole deposit, because that is the one line the
          // bank statement will show.
          {
            accountId: bank.id,
            debit: total.toFixed(2),
            credit: 0,
            description: reference ?? "Deposit",
          },
          ...lines.map((line, index) => ({
            accountId: line.accountId,
            debit: 0,
            credit: money(line.amount).toFixed(2),
            description: line.description ?? `Deposit line ${index + 1}`,
            classId: line.classId,
          })),
        ],
      });
      entryId = entry.id;
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "deposit.recorded",
        entityType: "JournalEntry",
        entityId: entry.id,
        summary: `${total.toFixed(2)} into ${bank.code} ${bank.name}${
          reference ? ` — ${reference}` : ""
        }`,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(back, thrown.message);
      throw thrown;
    }

    redirect(`/journal/${entryId}?deposit=1`);
  }

  return (
    <>
      <PageHeader
        title="Record a deposit"
        description="Money paid into an account. The bank is debited once, and what it came from is listed a line each — the same shape as the statement line you will reconcile it against."
      />

      <div className="mb-4">
        <Link href="/banking">
          <Button variant="ghost">Banking</Button>
        </Link>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}

      {banks.length === 0 ? (
        <Alert tone="warning">
          There is no cash or bank account in this book yet. Add one in the chart of accounts
          first — a deposit has to land somewhere.
        </Alert>
      ) : (
        <Card className="mt-4">
          <form action={record} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Date">
                <Input type="date" name="date" defaultValue={isoDate(today())} />
              </Field>
              <Field label="Deposited into">
                <SearchableSelect name="bankAccountId" defaultValue={banks[0]?.id}>
                  {banks.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.code} — {account.name}
                    </option>
                  ))}
                </SearchableSelect>
              </Field>
              <Field label="Reference" hint="Optional — the deposit slip or transfer number.">
                <Input name="reference" />
              </Field>
            </div>

            <div>
              <p className="mb-1 text-sm font-medium">Where it came from</p>
              <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                A line per source, and the deposit is their total. Money from a sale belongs on a
                sales receipt or an invoice first — this is for what no document covers, and for
                emptying undeposited funds into the bank.
              </p>
              <CodingLineEditor
                accounts={accounts}
                classes={classes}
                currency={company.baseCurrency}
                defaultAccountId={firstCodingAccount(accounts)}
                descriptionPlaceholder="What this part of it was"
              />
            </div>

            <Field label="Memo" hint="Optional. What the deposit was, in your own words.">
              <Input name="memo" />
            </Field>

            <div className="flex gap-2">
              <Button type="submit">Record deposit</Button>
              <Link href="/banking">
                <Button type="button" variant="secondary">
                  Cancel
                </Button>
              </Link>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Posted straight away as a journal entry in {company.baseCurrency} — correcting one
              means reversing it, as with any posting.
            </p>
          </form>
        </Card>
      )}
    </>
  );
}
