import Link from "next/link";
import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { withParentNames } from "@/lib/ledger/account-tree";
import { codingAccounts } from "@/lib/ledger/coding-accounts";
import { activeClasses } from "@/lib/classes/classes";
import { Alert, Button, PageHeader } from "@/components/ui";
import { ExpenseForm } from "../../expenses/expense-form";
import { createCheck } from "../../expenses/actions";

export const metadata = { title: pageTitle("Record a check") };

/**
 * A cheque written against a bank account (SPEC §8.4).
 *
 * The same record as a direct expense, and deliberately so: a cheque is money
 * out of an account, coded to what it bought, against whoever was paid. It
 * lands in the expenses list, on the P&L and in the vendor's history with
 * everything else, because "what did we spend with them?" must have one
 * answer and not two.
 *
 * What this screen changes is only what a cheque needs. It can be drawn on a
 * bank account and not a credit card — you cannot write a cheque against a
 * card — and the reference is called the cheque number, which is what the
 * person holding the stub is reading off it. That number is how the payment
 * is found again when it appears on the statement.
 */
export default async function RecordCheckPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const scope = await sectionScope("VENDORS");
  const params = await searchParams;

  const [company, vendors, accounts, bankAccounts, classes] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: scope.companyId },
      select: { baseCurrency: true },
    }),
    prisma.vendor.findMany({
      where: { ...scope.where, kind: "REGULAR", isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, defaultCurrency: true },
    }),
    codingAccounts(scope.companyId),
    // Cash accounts only. A credit card is money owed, and a cheque drawn on
    // one is not a thing that happens.
    prisma.account
      .findMany({
        where: { ...scope.where, isActive: true, subtype: "CASH" },
        orderBy: { code: "asc" },
        select: { parentId: true, id: true, code: true, name: true },
      })
      .then((rows) => withParentNames(scope.companyId, rows)),
    activeClasses(scope.companyId),
  ]);

  return (
    <>
      <PageHeader
        title="Record a check"
        description="A cheque written on a bank account. It is recorded as a direct expense, so it sits in the expenses list and on the vendor's history like everything else you spend."
      />
      <div className="mb-4">
        <Link href="/banking">
          <Button variant="ghost">Banking</Button>
        </Link>
      </div>

      {params.error ? <Alert tone="error">{params.error}</Alert> : null}

      {bankAccounts.length === 0 ? (
        <Alert tone="warning">
          There is no bank account in this book yet. Add one in the chart of accounts first — a
          cheque has to be drawn on something.
        </Alert>
      ) : (
        <ExpenseForm
          action={createCheck}
          kind="DIRECT"
          editing={null}
          parties={vendors}
          partyLabel="Pay to"
          partyRequired
          referenceLabel="Check no."
          referenceHint="Required — the number on the cheque, which is how it is found when it clears."
          accounts={accounts}
          classes={classes}
          paymentAccounts={bankAccounts}
          baseCurrency={company.baseCurrency}
          cancelHref="/banking"
          submitLabel="Record check"
        />
      )}
    </>
  );
}
