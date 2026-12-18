import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { codingAccounts } from "@/lib/ledger/coding-accounts";
import { VendorForm } from "../vendor-form";
import { Button, PageHeader } from "@/components/ui";

export const metadata = { title: pageTitle("New vendor") };

export default async function NewVendorPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const scope = await sectionScope("VENDORS");
  const { error } = await searchParams;

  const [company, accounts] = await Promise.all([
    prisma.company.findFirstOrThrow({ where: { id: scope.companyId } }),
    codingAccounts(scope.companyId),
  ]);

  return (
    <>
      <PageHeader title="New vendor" description="Saving opens their page, where notes live." />
      <div className="mb-4">
        <Link href="/vendors">
          <Button variant="ghost">← Back to all vendors list</Button>
        </Link>
      </div>
      <div className="max-w-xl">
        <VendorForm
          editing={null}
          baseCurrency={company.baseCurrency}
          accounts={accounts}
          error={error}
        />
      </div>
    </>
  );
}
