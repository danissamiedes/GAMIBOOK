import { pageTitle } from "@/lib/brand";
import { redirect } from "next/navigation";
import type { RecurringFrequency, ScheduledReportKind } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { failTo } from "@/lib/fail";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { PERIOD_OPTIONS, type PeriodKey } from "@/lib/reports/date-filter";
import { REPORT_KINDS, REPORT_LABELS } from "@/lib/reports/documents";
import {
  MAX_RECIPIENTS,
  RUN_STATUS_LABELS,
  cadenceLabel,
  firstRunDate,
  invalidAddresses,
  orderedReports,
  parseAddresses,
  periodLabel,
  sendScheduleNow,
} from "@/lib/reports/schedules";
import {
  Alert,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
} from "@/components/ui";

export const metadata = { title: pageTitle("Scheduled reports") };

const FREQUENCIES: { value: RecurringFrequency; label: string }[] = [
  { value: "WEEKLY", label: "Weekly" },
  { value: "BIWEEKLY", label: "Every two weeks" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "ANNUALLY", label: "Annually" },
];

const BACK = "/reports/schedules";

/**
 * Reports by email, on a schedule (SPEC §12).
 *
 * The recipients are typed by hand and printed back in full on this screen.
 * That is the whole safeguard: something leaves the building on a timer, so
 * the list of who gets it must never be hidden behind a link or summarised as
 * "3 recipients". The logic lives in `lib/reports/schedules.ts`; this page is
 * the form, the list and the audit trail.
 */
export default async function ReportSchedulesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; sent?: string; reason?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  // Setting up outbound mail is not a viewing right.
  scope.requireRole("OWNER", "BOOKKEEPER");
  const params = await searchParams;

  const [company, schedules, connection] = await Promise.all([
    prisma.company.findFirstOrThrow({
      where: { id: scope.companyId },
      select: { name: true, fiscalYearStartMonth: true, operatingTimeZone: true },
    }),
    prisma.reportSchedule.findMany({
      where: scope.where,
      orderBy: [{ isPaused: "asc" }, { nextRunDate: "asc" }],
      include: {
        runs: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    }),
    prisma.emailConnection.findUnique({
      where: { companyId: scope.companyId },
      select: { emailAddress: true },
    }),
  ]);

  const now = today();

  async function create(formData: FormData) {
    "use server";
    const inner = await sectionScope("REPORTS");
    inner.requireRole("OWNER", "BOOKKEEPER");

    const name = String(formData.get("name") || "").trim();
    if (!name) failTo(BACK, "Give the schedule a name");

    const reports = formData
      .getAll("reports")
      .map(String)
      .filter((value): value is ScheduledReportKind =>
        (REPORT_KINDS as string[]).includes(value),
      );
    if (reports.length === 0) failTo(BACK, "Choose at least one report to send");

    const toAddresses = parseAddresses(String(formData.get("to") || ""));
    const ccAddresses = parseAddresses(String(formData.get("cc") || ""));
    if (toAddresses.length === 0) failTo(BACK, "Give the schedule at least one recipient");

    const bad = invalidAddresses([...toAddresses, ...ccAddresses]);
    if (bad.length > 0) failTo(BACK, `Not an email address: ${bad.join(", ")}`);
    if (toAddresses.length + ccAddresses.length > MAX_RECIPIENTS) {
      failTo(BACK, `That is more than ${MAX_RECIPIENTS} recipients — send a smaller list`);
    }

    const periodKey = String(formData.get("periodKey") || "lastMonth") as PeriodKey;
    const customFrom = parseAccountingDate(String(formData.get("customFrom") || ""));
    const customTo = parseAccountingDate(String(formData.get("customTo") || ""));
    if (periodKey === "custom" && (!customFrom || !customTo)) {
      failTo(BACK, "Custom dates need both a start and an end");
    }

    const startDate = parseAccountingDate(String(formData.get("startDate") || ""));
    if (!startDate) failTo(BACK, "Give the schedule a start date");
    const endDate = parseAccountingDate(String(formData.get("endDate") || ""));
    if (endDate && endDate < startDate!) failTo(BACK, "The end date is before the start date");

    const frequency = String(formData.get("frequency")) as RecurringFrequency;
    const dayOfMonth = Number(formData.get("dayOfMonth") || startDate!.getUTCDate());

    const dates = {
      frequency,
      startDate: startDate!,
      dayOfMonth,
      dayOfWeek: startDate!.getUTCDay(),
      monthOfYear: startDate!.getUTCMonth() + 1,
    };

    const schedule = await prisma.reportSchedule.create({
      data: {
        companyId: inner.companyId,
        name,
        reports: orderedReports(reports),
        periodKey,
        customFrom: periodKey === "custom" ? customFrom : null,
        customTo: periodKey === "custom" ? customTo : null,
        ...dates,
        endDate,
        // The first occurrence on or after the start date, so a schedule saved
        // mid-month does not fire for a date already gone by.
        nextRunDate: firstRunDate(dates),
        toAddresses,
        ccAddresses,
        subject: String(formData.get("subject") || "").trim() || null,
        message: String(formData.get("message") || "").trim() || null,
        createdByUserId: inner.userId,
      },
    });

    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: "reportSchedule.created",
      entityType: "ReportSchedule",
      entityId: schedule.id,
      // The addresses go in the audit trail. Who a report was set to go to is
      // exactly the thing somebody will want to know in six months.
      summary: `${name} — ${frequency.toLowerCase()} to ${toAddresses.join(", ")}`,
    });
    redirect(`${BACK}?saved=1`);
  }

  async function togglePause(formData: FormData) {
    "use server";
    const inner = await sectionScope("REPORTS");
    inner.requireRole("OWNER", "BOOKKEEPER");
    const id = String(formData.get("scheduleId"));
    const schedule = await prisma.reportSchedule.findFirst({
      where: { id, companyId: inner.companyId },
    });
    if (!schedule) failTo(BACK, "Schedule not found");

    await prisma.reportSchedule.update({
      where: { id },
      data: { isPaused: !schedule!.isPaused },
    });
    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: schedule!.isPaused ? "reportSchedule.resumed" : "reportSchedule.paused",
      entityType: "ReportSchedule",
      entityId: id,
      summary: schedule!.name,
    });
    redirect(`${BACK}?saved=1`);
  }

  async function remove(formData: FormData) {
    "use server";
    const inner = await sectionScope("REPORTS");
    inner.requireRole("OWNER", "BOOKKEEPER");
    const id = String(formData.get("scheduleId"));
    const schedule = await prisma.reportSchedule.findFirst({
      where: { id, companyId: inner.companyId },
    });
    if (!schedule) failTo(BACK, "Schedule not found");

    await prisma.reportSchedule.delete({ where: { id } });
    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: "reportSchedule.deleted",
      entityType: "ReportSchedule",
      entityId: id,
      summary: `${schedule!.name} — was going to ${schedule!.toAddresses.join(", ")}`,
    });
    redirect(`${BACK}?saved=1`);
  }

  async function sendNow(formData: FormData) {
    "use server";
    const inner = await sectionScope("REPORTS");
    inner.requireRole("OWNER", "BOOKKEEPER");
    const id = String(formData.get("scheduleId"));

    const result = await sendScheduleNow({
      scheduleId: id,
      companyId: inner.companyId,
      userId: inner.userId,
      today: today(),
    });
    await writeAudit({
      companyId: inner.companyId,
      userId: inner.userId,
      action: "reportSchedule.sent",
      entityType: "ReportSchedule",
      entityId: id,
      summary: `Sent by hand — ${result.status}${result.reason ? `: ${result.reason}` : ""}`,
    });
    redirect(
      `${BACK}?sent=${result.status}${
        result.reason ? `&reason=${encodeURIComponent(result.reason)}` : ""
      }`,
    );
  }

  const sentMessage: Record<string, string> = {
    SENT: "Sent. It is in the email log with everything else.",
    FAILED: `The send failed: ${params.reason ?? "no reason given"}`,
    SKIPPED: `Nothing was sent: ${params.reason ?? "no reason given"}`,
    ALREADY_RUN: "That date had already been sent — nothing went twice.",
  };

  return (
    <>
      <PageHeader
        title="Scheduled reports"
        description={`${company.name} · sent from the books on a timer, to addresses you type in`}
      />

      {params.error ? <Alert tone="error">{params.error}</Alert> : null}
      {params.saved ? <Alert tone="success">Saved.</Alert> : null}
      {params.sent ? (
        <Alert tone={params.sent === "SENT" ? "success" : "error"}>
          {sentMessage[params.sent] ?? params.sent}
        </Alert>
      ) : null}

      {!connection ? (
        <Alert tone="warning">
          No email account is connected for {company.name}, so nothing can be
          sent yet. A schedule saved now will record each run as skipped until
          an account is connected under Settings → Email.
        </Alert>
      ) : null}

      {schedules.length === 0 ? (
        <EmptyState title="No scheduled reports">
          Nothing is being emailed on a timer. Add a schedule below to send a
          profit &amp; loss, balance sheet or aging to anyone you choose — a
          client, their accountant, yourself.
        </EmptyState>
      ) : (
        <Card className="mb-6">
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Schedule</th>
                <th className="py-2">Reports</th>
                <th className="py-2">Period</th>
                <th className="py-2">Sends</th>
                <th className="py-2">Goes to</th>
                <th className="py-2">Last run</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {schedules.map((schedule) => {
                const last = schedule.runs[0];
                const finished =
                  schedule.isPaused &&
                  schedule.endDate !== null &&
                  schedule.nextRunDate > schedule.endDate;
                return (
                  <tr
                    key={schedule.id}
                    className="border-b border-slate-100 align-top dark:border-slate-800/60"
                  >
                    <td className="py-2">
                      <div className="font-medium">{schedule.name}</div>
                      <div className="text-xs text-slate-500">
                        {finished
                          ? `Finished — ended ${formatAccountingDate(schedule.endDate!)}`
                          : schedule.isPaused
                            ? "Paused"
                            : `Next on ${formatAccountingDate(schedule.nextRunDate)}`}
                      </div>
                    </td>
                    <td className="py-2 text-sm">
                      {orderedReports(schedule.reports)
                        .map((kind) => REPORT_LABELS[kind])
                        .join(", ")}
                    </td>
                    <td className="py-2 text-sm">
                      {periodLabel(schedule, now, company.fiscalYearStartMonth)}
                    </td>
                    <td className="py-2 text-sm">{cadenceLabel(schedule)}</td>
                    <td className="py-2 text-xs">
                      {/* In full, never counted. Somebody has to be able to
                          read who is getting this without clicking. */}
                      <div>{schedule.toAddresses.join(", ")}</div>
                      {schedule.ccAddresses.length > 0 ? (
                        <div className="text-slate-500">
                          cc {schedule.ccAddresses.join(", ")}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2 text-xs">
                      {last ? (
                        <>
                          <div
                            className={
                              last.status === "SENT"
                                ? "text-emerald-700 dark:text-emerald-400"
                                : last.status === "FAILED"
                                  ? "text-red-700 dark:text-red-400"
                                  : "text-slate-500"
                            }
                          >
                            {RUN_STATUS_LABELS[last.status]}{" "}
                            {formatAccountingDate(last.scheduledDate)}
                          </div>
                          {last.reason ? (
                            <div className="text-slate-500">{last.reason}</div>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-slate-500">Never run</span>
                      )}
                    </td>
                    <td className="py-2">
                      <div className="flex flex-wrap justify-end gap-2">
                        <form action={sendNow}>
                          <input type="hidden" name="scheduleId" value={schedule.id} />
                          <Button variant="secondary" type="submit">
                            Send now
                          </Button>
                        </form>
                        <form action={togglePause}>
                          <input type="hidden" name="scheduleId" value={schedule.id} />
                          <Button variant="secondary" type="submit">
                            {schedule.isPaused ? "Resume" : "Pause"}
                          </Button>
                        </form>
                        <form action={remove}>
                          <input type="hidden" name="scheduleId" value={schedule.id} />
                          <Button variant="danger" type="submit">
                            Delete
                          </Button>
                        </form>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        </Card>
      )}

      <Card>
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">
          New schedule
        </h2>
        <form action={create} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" hint="What this pack is called in the list.">
              <Input name="name" required placeholder="Monthly pack" />
            </Field>
            <Field
              label="Period each report covers"
              hint="The same periods the report screens offer."
            >
              <Select name="periodKey" defaultValue="lastMonth">
                {PERIOD_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <fieldset>
            <legend className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
              Reports to send
            </legend>
            <div className="flex flex-wrap gap-4">
              {REPORT_KINDS.map((kind) => (
                <label key={kind} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="reports"
                    value={kind}
                    defaultChecked={kind === "PROFIT_LOSS" || kind === "BALANCE_SHEET"}
                    className="size-4 rounded border-slate-300 dark:border-slate-700"
                  />
                  {REPORT_LABELS[kind]}
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Each one is attached as a PDF, with its headline figures written
              into the email itself.
            </p>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="How often">
              <Select name="frequency" defaultValue="MONTHLY">
                {FREQUENCIES.map((frequency) => (
                  <option key={frequency.value} value={frequency.value}>
                    {frequency.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Day of month" hint="Clamped in short months — 31 is the 28th in February.">
              <Input type="number" name="dayOfMonth" min={1} max={31} defaultValue={1} />
            </Field>
            <Field label="Starts" hint="The first run falls on or after this date.">
              <Input type="date" name="startDate" required defaultValue={isoDate(now)} />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Ends (optional)" hint="Leave blank to carry on indefinitely.">
              <Input type="date" name="endDate" />
            </Field>
            <Field label="Custom period from" hint="Only used when the period above is Custom dates.">
              <Input type="date" name="customFrom" />
            </Field>
            <Field label="Custom period to">
              <Input type="date" name="customTo" />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="To"
              hint="Any addresses, separated by commas or new lines. They are shown in full in the list above."
            >
              <textarea
                name="to"
                rows={2}
                required
                className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                placeholder="owner@example.com, accountant@example.com"
              />
            </Field>
            <Field label="CC (optional)">
              <textarea
                name="cc"
                rows={2}
                className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </Field>
          </div>

          <Field label="Subject (optional)" hint="Blank uses the company, the reports and the period.">
            <Input name="subject" placeholder="" />
          </Field>

          <Field label="Covering note (optional)" hint="Goes at the top of the email, above the figures.">
            <textarea
              name="message"
              rows={3}
              className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </Field>

          <Button type="submit">Save schedule</Button>
        </form>
      </Card>
    </>
  );
}
