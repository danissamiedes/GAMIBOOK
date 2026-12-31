import Link from "next/link";
import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { codingAccounts } from "@/lib/ledger/coding-accounts";
import { Alert, Button, PageHeader } from "@/components/ui";
import { ExpenseForm } from "../../expenses/expense-form";
import { createConsultantBill } from "../../expenses/actions";
import { expenseToCopy } from "../../expenses/copy-source";
import { activeClasses } from "@/lib/classes/classes";

export const metadata = { title: pageTitle("Record a consultant bill") };

/** A consultant's reimbursement or agreed cost, on its own screen (SPEC §8.2). */
export default async function NewConsultantBillPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; copy?: string }>;
}) {
  const scope = await sectionScope("CONSULTANTS");
  const params = await searchParams;
  const copied = params.copy
    ? await expenseToCopy({ companyId: scope.companyId }, params.copy, "CONSULTANT")
    : null;

  const [company, consultants, accounts, classes] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: scope.companyId },
      select: { baseCurrency: true },
    }),
    prisma.vendor.findMany({
      where: { ...scope.where, kind: "CONSULTANT", isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, defaultCurrency: true },
    }),
    codingAccounts(scope.companyId),
    activeClasses(scope.companyId),
  ]);

  return (
    <>
      <PageHeader
        title="Record a consultant bill"
        description="What a consultant is owed outside a work order — a reimbursement, an agreed cost."
      />
      <div className="mb-4">
        <Link href="/consultant-bills">
          <Button variant="ghost">All consultant bills</Button>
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
        action={createConsultantBill}
        kind="BILL"
        editing={null}
        parties={consultants}
        partyLabel="Consultant"
        partyKind="CONSULTANT"
        partyRequired
        accounts={accounts}
        classes={classes}
        paymentAccounts={[]}
        baseCurrency={company.baseCurrency}
        cancelHref="/consultant-bills"
        showFileLink={false}
      />
    </>
  );
}
