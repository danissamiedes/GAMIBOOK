import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { classUsage, updateClass } from "@/lib/classes/classes";
import { PostingError } from "@/lib/errors";
import { failTo } from "@/lib/fail";
import { Alert, Button, Card, Field, Input, PageHeader, Select } from "@/components/ui";

export const metadata = { title: pageTitle("Class") };

/**
 * One class (SPEC §12.1 extension).
 *
 * There is no delete. A class that has been coded to is part of what the books
 * say, and removing it would silently move every line to Unclassified; retiring
 * it takes it off the pickers and leaves the history and the report column
 * exactly as they were.
 */
export default async function ClassPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const { id } = await params;
  const scope = await sectionScope("SETTINGS");
  const { error, saved } = await searchParams;

  const item = await prisma.class.findFirst({ where: { id, ...scope.where } });
  if (!item) notFound();

  const usage = await classUsage(scope.companyId, item.id);
  const coded = usage.journalLines + usage.documentLines;

  async function save(formData: FormData) {
    "use server";
    const inner = await sectionScope("SETTINGS");
    try {
      await updateClass({
        companyId: inner.companyId,
        classId: id,
        name: String(formData.get("name") || ""),
        code: String(formData.get("code") || ""),
        description: String(formData.get("description") || ""),
        isActive: String(formData.get("isActive") || "true") === "true",
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "class.updated",
        entityType: "Class",
        entityId: id,
        summary: String(formData.get("name") || ""),
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo(`/classes/${id}`, thrown.message);
      throw thrown;
    }
    redirect(`/classes/${id}?saved=1`);
  }

  return (
    <>
      <PageHeader title={item.name} description={item.description ?? undefined} />

      <div className="mb-4 flex flex-wrap gap-2">
        <Link href="/classes">
          <Button variant="ghost">← Back to all classes list</Button>
        </Link>
        <Link href="/reports/profit-loss-by-class">
          <Button variant="ghost">P&amp;L by class</Button>
        </Link>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {saved ? <Alert tone="success">Saved.</Alert> : null}

      <Card>
        <form action={save} className="max-w-lg space-y-4">
          <Field label="Name">
            <Input name="name" defaultValue={item.name} required />
          </Field>
          <Field label="Code" hint="Optional. Sorts the list and prefixes the picker.">
            <Input name="code" defaultValue={item.code ?? ""} />
          </Field>
          <Field label="Description">
            <Input name="description" defaultValue={item.description ?? ""} />
          </Field>
          <Field
            label="Status"
            hint={
              coded > 0
                ? `Retiring takes it off every picker. The ${coded.toLocaleString()} line${
                    coded === 1 ? "" : "s"
                  } already coded to it keep it, and so does the report.`
                : "Retiring takes it off every picker. Nothing is coded to it yet."
            }
          >
            <Select name="isActive" defaultValue={item.isActive ? "true" : "false"}>
              <option value="true">Active</option>
              <option value="false">Retired</option>
            </Select>
          </Field>
          <Button type="submit">Save changes</Button>
        </form>
      </Card>

      <Card className="mt-6" tone="muted">
        <h2 className="mb-2 text-sm font-semibold">What is coded to it</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {usage.journalLines.toLocaleString()} ledger line
          {usage.journalLines === 1 ? "" : "s"} and{" "}
          {usage.documentLines.toLocaleString()} document line
          {usage.documentLines === 1 ? "" : "s"}. The ledger lines are what the
          report reads; the document lines are what the forms will show next
          time one of those documents is opened.
        </p>
      </Card>
    </>
  );
}
