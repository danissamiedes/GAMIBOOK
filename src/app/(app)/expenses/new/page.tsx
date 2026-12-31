import Link from "next/link";
import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { withParentNames } from "@/lib/ledger/account-tree";
import { codingAccounts } from "@/lib/ledger/coding-accounts";
import { Alert, Button, PageHeader } from "@/components/ui";
import { ExpenseForm } from "../expense-form";
import { createDirectExpense, createVendorBill } from "../actions";
import { expenseToCopy } from "../copy-source";
import { activeClasses } from "@/lib/classes/classes";

export const metadata = { title: pageTitle("Record an expense") };

/**
 * Recording a direct expense or a bill, on a screen of its own (SPEC §8.2).
 *
 * Two kinds, one form, chosen by the tab that was clicked — not a toggle
 * inside the form, which is how a bill gets recorded as already paid.
 */
export default async function NewExpensePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; error?: string; inbox?: string; copy?: string }>;
}) {
  const scope = await sectionScope("VENDORS");
  const params = await searchParams;

  // A copy opens on the tab the document it came from belongs to: copying a
  // bill and landing on the direct-expense form would record it as paid.
  const copied = params.copy
    ? await expenseToCopy({ companyId: scope.companyId }, params.copy, "REGULAR")
    : null;
  const bill = copied ? copied.prefill.kind === "BILL" : params.tab === "bill";

  const [company, vendors, accounts, paymentAccounts, classes] = await Promise.all([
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
    prisma.account.findMany({
      where: { ...scope.where, isActive: true, subtype: { in: ["CASH", "CREDIT_CARD"] } },
      orderBy: { code: "asc" },
      select: { parentId: true, id: true, code: true, name: true },
    }).then((rows) => withParentNames(scope.companyId, rows)),
    activeClasses(scope.companyId),
  ]);

  // Started from a forwarded email, if the inbox sent us here. Read inside
  // this company's scope: an id in the address proves nothing.
  const fromInbox = params.inbox
    ? await prisma.inboxMessage.findFirst({
        where: { id: params.inbox, ...scope.where, status: "WAITING" },
        include: { attachments: { orderBy: { createdAt: "asc" } } },
      })
    : null;

  const back = params.inbox
    ? "/receipts?tab=email"
    : `/expenses?tab=${bill ? "bill" : "direct"}`;

  return (
    <>
      <PageHeader
        title={bill ? "Record a bill" : "Record a direct expense"}
        description={
          bill
            ? "Owed now, paid later. It sits in accounts payable until it is settled."
            : "Paid as you record it, straight out of the account you name."
        }
      />
      <div className="mb-4">
        <Link href={back}>
          <Button variant="ghost">All expenses</Button>
        </Link>
      </div>

      {params.error ? <Alert tone="error">{params.error}</Alert> : null}

      <ExpenseForm
        intro={
          copied ? (
            <Alert tone="info">
              Copied from {copied.from}. Nothing is recorded until you save it — check the date
              and the reference first.
            </Alert>
          ) : null
        }
        prefill={copied?.prefill ?? null}
        action={bill ? createVendorBill : createDirectExpense}
        kind={bill ? "BILL" : "DIRECT"}
        editing={null}
        parties={vendors}
        partyLabel="Vendor"
        partyRequired
        accounts={accounts}
        classes={classes}
        paymentAccounts={paymentAccounts}
        baseCurrency={company.baseCurrency}
        cancelHref={back}
        startingFrom={
          fromInbox
            ? {
                messageId: fromInbox.id,
                subject: fromInbox.subject,
                from: fromInbox.fromAddress,
                fileUrl: fromInbox.attachments.find((file) => file.viewUrl)?.viewUrl ?? null,
              }
            : null
        }
      />
    </>
  );
}
