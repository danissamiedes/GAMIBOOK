import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { sectionScope } from "@/lib/session-scope";
import { codingAccounts } from "@/lib/ledger/coding-accounts";
import { ConsultantForm } from "../consultant-form";
import { Button, PageHeader } from "@/components/ui";

export const metadata = { title: pageTitle("New consultant") };

export default async function NewConsultantPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const scope = await sectionScope("CONSULTANTS");
  const { error } = await searchParams;

  const accounts = await codingAccounts(scope.companyId);

  return (
    <>
      <PageHeader title="New consultant" description="Saving opens their page, where notes live." />
      <div className="mb-4">
        <Link href="/consultants">
          <Button variant="ghost">← Back to all consultants list</Button>
        </Link>
      </div>
      <div className="max-w-xl">
        <ConsultantForm editing={null} accounts={accounts} error={error} />
      </div>
    </>
  );
}
