import { pageTitle } from "@/lib/brand";
import { notFound, redirect } from "next/navigation";
import type { EnquiryStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { companyScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { failTo } from "@/lib/fail";
import { formatDateTimeInZone } from "@/lib/time/zone";
import { canReadEnquiries, notifyEnquiry } from "@/lib/marketing/enquiries";
import { CONTACT_EMAIL } from "@/components/marketing/content";
import { FilterSelect } from "@/components/filter-select";
import { Alert, Button, Card, EmptyState, PageHeader, Pagination } from "@/components/ui";
import { pageHref, pageSummary, readPage } from "@/lib/pagination";

export const metadata = { title: pageTitle("Website enquiries") };

const BACK = "/enquiries";

const STATUS_OPTIONS = [
  { value: "", label: "All enquiries" },
  { value: "NEW", label: "New" },
  { value: "CONTACTED", label: "Contacted" },
  { value: "CLOSED", label: "Closed" },
];

const STATUS_STYLES: Record<EnquiryStatus, string> = {
  NEW: "bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-200",
  CONTACTED: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  CLOSED: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

/**
 * Leads from the public contact form (SPEC §19).
 *
 * Not company-scoped and not role-gated: these belong to the practice that
 * runs the website, not to any book in it, so the gate is the allow-list in
 * `ENQUIRY_ADMIN_EMAILS`. Anyone else gets a 404 rather than a refusal —
 * there is no reason for a subscriber to learn this screen exists.
 */
export default async function EnquiriesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string; size?: string; error?: string; saved?: string }>;
}) {
  // A session first, so this behaves like every other screen behind the login.
  const scope = await companyScope();
  if (!(await canReadEnquiries(scope.userId))) notFound();

  const params = await searchParams;
  const status = STATUS_OPTIONS.some((option) => option.value === params.status && option.value)
    ? (params.status as EnquiryStatus)
    : null;

  const where = status ? { status } : {};
  const page = readPage(params);

  const [company, total, enquiries, newCount] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: scope.companyId },
      select: { operatingTimeZone: true },
    }),
    prisma.websiteEnquiry.count({ where }),
    prisma.websiteEnquiry.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: page.skip,
      take: page.size,
    }),
    prisma.websiteEnquiry.count({ where: { status: "NEW" } }),
  ]);

  const summary = pageSummary(page, total, "enquiry", "enquiries");

  async function setStatus(formData: FormData) {
    "use server";
    const inner = await companyScope();
    if (!(await canReadEnquiries(inner.userId))) notFound();

    const id = String(formData.get("enquiryId"));
    const next = String(formData.get("status")) as EnquiryStatus;
    const enquiry = await prisma.websiteEnquiry.findUnique({ where: { id } });
    if (!enquiry) failTo(BACK, "That enquiry is no longer here");

    await prisma.websiteEnquiry.update({
      where: { id },
      data: {
        status: next,
        // Who picked it up and when, recorded the first time somebody does.
        handledAt: next === "NEW" ? null : (enquiry!.handledAt ?? new Date()),
        handledByUserId: next === "NEW" ? null : (enquiry!.handledByUserId ?? inner.userId),
      },
    });
    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: "websiteEnquiry.status",
      entityType: "WebsiteEnquiry",
      entityId: id,
      summary: `${enquiry!.name} — ${next.toLowerCase()}`,
    });
    redirect(`${BACK}?saved=1`);
  }

  async function saveNote(formData: FormData) {
    "use server";
    const inner = await companyScope();
    if (!(await canReadEnquiries(inner.userId))) notFound();

    const id = String(formData.get("enquiryId"));
    const notes = String(formData.get("notes") || "").trim().slice(0, 4000);
    await prisma.websiteEnquiry.update({ where: { id }, data: { notes: notes || null } });
    redirect(`${BACK}?saved=1`);
  }

  async function resend(formData: FormData) {
    "use server";
    const inner = await companyScope();
    if (!(await canReadEnquiries(inner.userId))) notFound();

    const id = String(formData.get("enquiryId"));
    const enquiry = await prisma.websiteEnquiry.findUnique({ where: { id } });
    if (!enquiry) failTo(BACK, "That enquiry is no longer here");

    const { enquiry: updated } = await notifyEnquiry(enquiry!);
    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: "websiteEnquiry.resent",
      entityType: "WebsiteEnquiry",
      entityId: id,
      summary: updated.mailProblem ?? "Sent",
    });
    redirect(updated.mailProblem ? `${BACK}?error=${encodeURIComponent(updated.mailProblem)}` : `${BACK}?saved=1`);
  }

  const when = (date: Date) => formatDateTimeInZone(date, company.operatingTimeZone);

  return (
    <>
      <PageHeader
        title="Website enquiries"
        description={`People who filled in the contact form on gamibook.com${
          newCount > 0 ? ` · ${newCount} waiting for a reply` : ""
        }`}
      />

      {params.error ? <Alert tone="error">{params.error}</Alert> : null}
      {params.saved ? <Alert tone="success">Saved.</Alert> : null}

      <Card className="mb-4">
        <form className="flex flex-wrap items-end gap-3">
          <FilterSelect name="status" label="Show" options={STATUS_OPTIONS} value={params.status ?? ""} />
        </form>
      </Card>

      {enquiries.length === 0 ? (
        <EmptyState title="No enquiries yet">
          Nobody has filled in the contact form{status ? " with that status" : ""} yet. They land
          here the moment somebody presses the button, whether or not the emails get through.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          {enquiries.map((enquiry) => (
            <Card key={enquiry.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                      {enquiry.name}
                    </h2>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[enquiry.status]}`}
                    >
                      {enquiry.status === "NEW"
                        ? "New"
                        : enquiry.status === "CONTACTED"
                          ? "Contacted"
                          : "Closed"}
                    </span>
                  </div>
                  <div className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    <a href={`mailto:${enquiry.email}`} className="underline">
                      {enquiry.email}
                    </a>
                    {enquiry.business ? ` · ${enquiry.business}` : ""}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {when(enquiry.createdAt)} · {enquiry.plan} · {enquiry.system}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {(["NEW", "CONTACTED", "CLOSED"] as EnquiryStatus[])
                    .filter((value) => value !== enquiry.status)
                    .map((value) => (
                      <form action={setStatus} key={value}>
                        <input type="hidden" name="enquiryId" value={enquiry.id} />
                        <input type="hidden" name="status" value={value} />
                        <Button variant="secondary" type="submit">
                          {value === "NEW"
                            ? "Reopen"
                            : value === "CONTACTED"
                              ? "Mark contacted"
                              : "Close"}
                        </Button>
                      </form>
                    ))}
                </div>
              </div>

              {enquiry.message ? (
                <p className="mt-3 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
                  {enquiry.message}
                </p>
              ) : (
                <p className="mt-3 text-sm italic text-slate-500">No message.</p>
              )}

              {/* The mail is a convenience on top of this row; when it did not
                  get through, say so here rather than let somebody assume the
                  visitor was acknowledged. */}
              {enquiry.mailProblem ? (
                <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <span className="flex-1">{enquiry.mailProblem}</span>
                  <form action={resend}>
                    <input type="hidden" name="enquiryId" value={enquiry.id} />
                    <Button variant="secondary" type="submit">
                      Try the emails again
                    </Button>
                  </form>
                </div>
              ) : (
                <p className="mt-3 text-xs text-slate-500">
                  Emailed to {CONTACT_EMAIL}, and acknowledged to {enquiry.email}.
                </p>
              )}

              <form action={saveNote} className="mt-3 flex flex-wrap items-end gap-2">
                <input type="hidden" name="enquiryId" value={enquiry.id} />
                <textarea
                  name="notes"
                  rows={2}
                  defaultValue={enquiry.notes ?? ""}
                  placeholder="Notes — what you talked about, what happens next…"
                  className="min-w-64 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <Button variant="secondary" type="submit">
                  Save note
                </Button>
              </form>
            </Card>
          ))}
        </div>
      )}

      <Pagination
        summary={summary}
        previousHref={pageHref(BACK, { status: params.status, size: params.size }, page.page - 1)}
        nextHref={pageHref(BACK, { status: params.status, size: params.size }, page.page + 1)}
      />
    </>
  );
}
