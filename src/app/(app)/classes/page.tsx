import { pageTitle } from "@/lib/brand";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { createClass } from "@/lib/classes/classes";
import { PostingError } from "@/lib/errors";
import { failTo } from "@/lib/fail";
import {
  Alert,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
} from "@/components/ui";

export const metadata = { title: pageTitle("Classes") };

/**
 * Classes (SPEC §12.1 extension): the second dimension a line can carry.
 *
 * Settings, not Reporting, even though the report is the reason it exists —
 * opening a class changes what every document form asks for, which is the same
 * kind of decision as adding an account.
 */
export default async function ClassesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; added?: string }>;
}) {
  const scope = await sectionScope("SETTINGS");
  const { error, added } = await searchParams;

  const classes = await prisma.class.findMany({
    where: scope.where,
    orderBy: [{ isActive: "desc" }, { code: "asc" }, { name: "asc" }],
  });

  async function create(formData: FormData) {
    "use server";
    const inner = await sectionScope("SETTINGS");
    try {
      const created = await createClass({
        companyId: inner.companyId,
        name: String(formData.get("name") || ""),
        code: String(formData.get("code") || ""),
        description: String(formData.get("description") || ""),
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "class.created",
        entityType: "Class",
        entityId: created.id,
        summary: created.name,
      });
    } catch (thrown) {
      if (thrown instanceof PostingError) failTo("/classes", thrown.message);
      throw thrown;
    }
    redirect("/classes?added=1");
  }

  return (
    <>
      <PageHeader
        title="Classes"
        description="Which part of the business a line belongs to — a branch, a property, a project."
      />

      {error ? <Alert tone="error">{error}</Alert> : null}
      {added ? <Alert tone="success">Class added.</Alert> : null}

      <div className="mt-4 grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          {classes.length === 0 ? (
            <EmptyState title="No classes yet">
              Optional. Until you add one, no form asks for a class and nothing
              changes. Add one and a Class column appears on invoices, bills,
              orders, receipts and journal entries — always optional there too.
            </EmptyState>
          ) : (
            <DataTable>
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th className="py-2">Code</th>
                  <th className="py-2">Name</th>
                  <th className="py-2">Description</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {classes.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 tabular-nums text-slate-500">{item.code ?? "—"}</td>
                    <td className="py-2">
                      <Link className="underline" href={`/classes/${item.id}`}>
                        {item.name}
                      </Link>
                    </td>
                    <td className="py-2 text-slate-500">{item.description ?? "—"}</td>
                    <td className="py-2 text-slate-500">
                      {item.isActive ? "Active" : "Retired"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}

          {classes.length > 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              <Link className="underline" href="/reports/profit-loss-by-class">
                Profit &amp; loss by class
              </Link>{" "}
              puts one column against each of these, and an Unclassified column
              for everything coded to none.
            </p>
          ) : null}
        </Card>

        <Card tone="muted">
          <h2 className="mb-3 text-sm font-semibold">Add a class</h2>
          <form action={create} className="space-y-4">
            <Field label="Name">
              <Input name="name" required placeholder="Cebu branch" />
            </Field>
            <Field label="Code" hint="Optional. Sorts the list and prefixes the picker.">
              <Input name="code" placeholder="CEB" />
            </Field>
            <Field label="Description">
              <Input name="description" />
            </Field>
            <Button type="submit">Add class</Button>
          </form>
        </Card>
      </div>
    </>
  );
}
