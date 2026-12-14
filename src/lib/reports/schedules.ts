import type { Prisma, ReportSchedule, ScheduledReportKind } from "@prisma/client";
import { prisma } from "@/lib/db";
import { isoDate } from "@/lib/dates";
import { sendEmail, type PreparedEmail } from "@/lib/email/send";
import {
  occurrenceAfter,
  occurrenceOnOrAfter,
  operatingHour,
  operatingToday,
  type Schedule,
} from "@/lib/invoices/recurring";
import { resolvePeriod, type PeriodParams } from "./date-filter";
import { reportRange } from "./report-range";
import {
  REPORT_KINDS,
  REPORT_LABELS,
  buildReportDocument,
  renderReportDocument,
  type ReportDocument,
} from "./documents";

/**
 * Reports on a schedule, by email (SPEC §12).
 *
 * The one scheduled job in this application that sends mail outside the
 * company. That is deliberate and narrow: a person typed the addresses in and
 * can read them back on the schedule screen, and a report only restates what
 * the books already say. Documents are still not sent by any timer — an
 * invoice reaches a customer when somebody presses the button, and nothing
 * here changes that.
 *
 * Two things carry the weight, both borrowed from recurring invoices rather
 * than written again:
 *
 * - **The date arithmetic** is `lib/invoices/recurring.ts`. "The 31st" in
 *   February and a fortnight that must not drift are solved there already.
 * - **Idempotency** is the unique constraint on (scheduleId, scheduledDate).
 *   The row is claimed, and the schedule advanced, in one transaction before
 *   a single PDF is rendered. A second run loses that race and does nothing.
 *
 * `nextRunDate` advances even when the send fails. Mailing a client the same
 * statement twice is worse than not mailing it at all, and a failure is on the
 * schedule screen with its reason, where somebody can read it and send the
 * copy by hand.
 */

/** Not before this local hour, so nobody's report arrives at 02:00. */
const RUN_HOUR = 6;

/** A sanity bound, not a licence: more than this is a mailing list. */
export const MAX_RECIPIENTS = 25;

/** How many missed dates to walk when a schedule has been dormant. */
const CATCH_UP_CAP = 60;

/**
 * Addresses as typed — commas, semicolons, spaces or separate lines.
 *
 * Case is left alone in the local part because it can matter, and duplicates
 * are dropped case-insensitively because they do not.
 */
export function parseAddresses(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of (raw ?? "").split(/[,;\s]+/)) {
    const address = piece.trim();
    if (!address) continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(address);
  }
  return out;
}

/**
 * The ones that are not addresses at all.
 *
 * Deliberately shallow — a local part, an @, a dotted domain. Anything
 * stricter rejects addresses that work, and the only real proof is a bounce.
 */
export function invalidAddresses(addresses: string[]): string[] {
  return addresses.filter((address) => !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(address));
}

/** The reports a schedule carries, in statement order whatever order they were saved in. */
export function orderedReports(reports: ScheduledReportKind[]): ScheduledReportKind[] {
  return REPORT_KINDS.filter((kind) => reports.includes(kind));
}

type ScheduleDates = Pick<
  ReportSchedule,
  "frequency" | "startDate" | "dayOfMonth" | "dayOfWeek" | "monthOfYear"
>;

/** The schedule as the shared arithmetic wants it. */
export function toSchedule(schedule: ScheduleDates): Schedule {
  return {
    frequency: schedule.frequency,
    startDate: schedule.startDate,
    dayOfMonth: schedule.dayOfMonth,
    dayOfWeek: schedule.dayOfWeek,
    monthOfYear: schedule.monthOfYear,
  };
}

/** The first date a newly saved or re-dated schedule should run. */
export function firstRunDate(schedule: ScheduleDates): Date {
  return occurrenceOnOrAfter(toSchedule(schedule), schedule.startDate);
}

/** Every date owed up to and including `today`, oldest first. */
export function dueDates(
  schedule: ScheduleDates & Pick<ReportSchedule, "nextRunDate" | "endDate">,
  today: Date,
): Date[] {
  const out: Date[] = [];
  let cursor = schedule.nextRunDate;
  while (cursor <= today && out.length < CATCH_UP_CAP) {
    if (schedule.endDate && cursor > schedule.endDate) break;
    out.push(cursor);
    cursor = occurrenceAfter(toSchedule(schedule), cursor);
  }
  return out;
}

type SchedulePeriod = Pick<ReportSchedule, "companyId" | "periodKey" | "customFrom" | "customTo">;

function periodParams(schedule: SchedulePeriod): PeriodParams {
  return {
    period: schedule.periodKey,
    from: schedule.customFrom ? isoDate(schedule.customFrom) : undefined,
    to: schedule.customTo ? isoDate(schedule.customTo) : undefined,
  };
}

/**
 * The dates a schedule's reports cover.
 *
 * Resolved the same way the report screens resolve their dropdown, against
 * the same financial year, so "Last Month" in a scheduled email and "Last
 * Month" on screen are the same two dates.
 */
export async function scheduleWindow(
  schedule: SchedulePeriod,
  today: Date,
  fiscalYearStartMonth: number,
): Promise<{ from: Date; to: Date; label: string }> {
  const params = periodParams(schedule);
  const range = await reportRange(schedule.companyId, params, today, fiscalYearStartMonth);
  return {
    from: range.from,
    to: range.to,
    label: resolvePeriod(params, today, fiscalYearStartMonth).label,
  };
}

/** What the period reads as on the schedule screen, without touching the books. */
export function periodLabel(
  schedule: Pick<ReportSchedule, "periodKey" | "customFrom" | "customTo">,
  today: Date,
  fiscalYearStartMonth = 1,
): string {
  return resolvePeriod(
    periodParams({ ...schedule, companyId: "" }),
    today,
    fiscalYearStartMonth,
  ).label;
}

/** "Monthly on the 1st", "Every other week", "Annually in April". */
export function cadenceLabel(schedule: ScheduleDates): string {
  const day = schedule.dayOfMonth ?? schedule.startDate.getUTCDate();
  const ordinal = (n: number) => {
    const suffix =
      n % 100 >= 11 && n % 100 <= 13
        ? "th"
        : n % 10 === 1
          ? "st"
          : n % 10 === 2
            ? "nd"
            : n % 10 === 3
              ? "rd"
              : "th";
    return `${n}${suffix}`;
  };
  const weekday = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ][schedule.dayOfWeek ?? schedule.startDate.getUTCDay()];
  const month = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ][(schedule.monthOfYear ?? schedule.startDate.getUTCMonth() + 1) - 1];

  switch (schedule.frequency) {
    case "WEEKLY":
      return `Weekly on ${weekday}`;
    case "BIWEEKLY":
      return `Every other ${weekday}`;
    case "MONTHLY":
      return `Monthly on the ${ordinal(day)}`;
    case "QUARTERLY":
      return `Quarterly on the ${ordinal(day)}`;
    case "ANNUALLY":
      return `Annually on ${month} ${ordinal(day)}`;
  }
}

export type BuiltScheduleEmail = {
  email: PreparedEmail;
  documents: ReportDocument[];
  window: { from: Date; to: Date; label: string };
};

/**
 * The email a schedule would send today, built but not sent.
 *
 * Used by the send itself, by the "Send a test copy" button and by the
 * preview, so what somebody checks is what goes out.
 */
export async function buildScheduleEmail(options: {
  schedule: ReportSchedule;
  today: Date;
}): Promise<BuiltScheduleEmail> {
  const { schedule } = options;
  const company = await prisma.company.findFirstOrThrow({
    where: { id: schedule.companyId },
    select: { name: true, fiscalYearStartMonth: true },
  });

  const window = await scheduleWindow(schedule, options.today, company.fiscalYearStartMonth);
  const kinds = orderedReports(schedule.reports);

  const documents: ReportDocument[] = [];
  for (const kind of kinds) {
    // One at a time: four reports in parallel means four sets of ledger
    // queries at once, and a cron run is in no hurry.
    documents.push(
      await buildReportDocument(kind, {
        companyId: schedule.companyId,
        window: { from: window.from, to: window.to },
      }),
    );
  }

  const attachments = [];
  for (const document of documents) {
    attachments.push({
      filename: document.filename,
      content: await renderReportDocument(schedule.companyId, document),
      contentType: "application/pdf",
    });
  }

  const lines: string[] = [];
  const note = schedule.message?.trim();
  if (note) lines.push(note, "");
  lines.push(
    `${company.name} — reports for ${window.label.toLowerCase()}.`,
    "",
  );

  // The figures in the body, not only in the attachment. A PDF nobody opens
  // on a phone is a report nobody read.
  for (const document of documents) {
    lines.push(document.title.toUpperCase());
    const width = Math.max(...document.headline.map((figure) => figure.label.length));
    for (const figure of document.headline) {
      lines.push(`  ${figure.label.padEnd(width + 2, " ")}${figure.value}`);
    }
    lines.push("");
  }

  lines.push(
    documents.length === 1 ? "Attached:" : "Attached, in full:",
    ...documents.map((document) => `  ${document.filename}`),
    "",
    `Sent on a schedule ("${schedule.name}") set up in ${company.name}'s books.`,
    "Reply to this email if anything looks wrong.",
  );

  const subject =
    schedule.subject?.trim() ||
    `${company.name} — ${kinds.map((kind) => REPORT_LABELS[kind]).join(", ")} — ${window.label}`;

  return {
    email: {
      to: schedule.toAddresses,
      cc: schedule.ccAddresses,
      subject,
      body: lines.join("\n"),
      attachments,
      relatedType: "reportSchedule",
      relatedId: schedule.id,
      recipientName: schedule.name,
    },
    documents,
    window,
  };
}

export type ScheduleRunResult = {
  scheduleId: string;
  scheduledDate: string;
  status: "SENT" | "FAILED" | "SKIPPED" | "ALREADY_RUN";
  reason?: string;
  emailLogId?: string;
};

/** Nothing to send, and why — checked before anything is rendered. */
async function skipReason(schedule: ReportSchedule): Promise<string | null> {
  if (schedule.toAddresses.length === 0) return "No recipients on the schedule.";
  if (schedule.reports.length === 0) return "No reports chosen on the schedule.";
  const connection = await prisma.emailConnection.findUnique({
    where: { companyId: schedule.companyId },
    select: { id: true },
  });
  if (!connection && process.env.EMAIL_DRY_RUN !== "true") {
    return "No email account is connected for this company.";
  }
  return null;
}

/**
 * Claim one scheduled date and advance the schedule, in one transaction.
 *
 * Returns null when another run got there first. The claim is recorded as
 * FAILED with a reason, so a crash between here and the send reads as a
 * failure rather than as a success or as nothing at all.
 */
async function claim(
  schedule: ReportSchedule,
  scheduledDate: Date,
  initial: { status: "FAILED" | "SKIPPED"; reason: string },
): Promise<{ runId: string } | null> {
  const next = occurrenceAfter(toSchedule(schedule), scheduledDate);
  const ended = schedule.endDate ? next > schedule.endDate : false;

  try {
    const run = await prisma.$transaction(async (tx) => {
      const created = await tx.reportScheduleRun.create({
        data: {
          scheduleId: schedule.id,
          scheduledDate,
          status: initial.status,
          reason: initial.reason,
        },
        select: { id: true },
      });
      await tx.reportSchedule.update({
        where: { id: schedule.id },
        data: {
          nextRunDate: next,
          lastRunDate: scheduledDate,
          // Past its end date there is nothing left to do. The screen reads
          // this as "finished" rather than "paused", because endDate is set.
          ...(ended ? { isPaused: true } : {}),
        },
      });
      return created;
    });
    return { runId: run.id };
  } catch (error) {
    if ((error as Prisma.PrismaClientKnownRequestError)?.code === "P2002") return null;
    throw error;
  }
}

async function finish(
  runId: string,
  data: { status: "SENT" | "FAILED" | "SKIPPED"; reason?: string | null; emailLogId?: string | null },
) {
  await prisma.reportScheduleRun.update({
    where: { id: runId },
    data: { status: data.status, reason: data.reason ?? null, emailLogId: data.emailLogId ?? null },
  });
}

/** Send one schedule's reports for one date. */
export async function runSchedule(options: {
  schedule: ReportSchedule;
  scheduledDate: Date;
  today: Date;
}): Promise<ScheduleRunResult> {
  const { schedule, scheduledDate } = options;
  const base = { scheduleId: schedule.id, scheduledDate: isoDate(scheduledDate) };

  const skip = await skipReason(schedule);
  if (skip) {
    const claimed = await claim(schedule, scheduledDate, { status: "SKIPPED", reason: skip });
    if (!claimed) return { ...base, status: "ALREADY_RUN" };
    return { ...base, status: "SKIPPED", reason: skip };
  }

  const claimed = await claim(schedule, scheduledDate, {
    status: "FAILED",
    reason: "Interrupted before the send finished.",
  });
  if (!claimed) return { ...base, status: "ALREADY_RUN" };

  try {
    // Built against the scheduled date, not the clock: a run catching up on
    // last week's date must still send last week's report.
    const built = await buildScheduleEmail({ schedule, today: scheduledDate });
    const sent = await sendEmail({
      companyId: schedule.companyId,
      email: built.email,
      userId: schedule.createdByUserId,
    });
    await finish(claimed.runId, {
      status: sent.status,
      reason: sent.error ?? null,
      emailLogId: sent.emailLogId,
    });
    return {
      ...base,
      status: sent.status,
      reason: sent.error ?? undefined,
      emailLogId: sent.emailLogId,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await finish(claimed.runId, { status: "FAILED", reason: reason.slice(0, 1000) });
    return { ...base, status: "FAILED", reason };
  }
}

/**
 * The scheduled job.
 *
 * Each company is read in its own operating zone and left alone until 06:00
 * there, the same rule recurring invoices follow. A schedule that missed
 * several dates — the job was off, the books were asleep — sends only the
 * most recent one; the dates in between are recorded as skipped rather than
 * posting a client five statements in one morning.
 */
export async function runReportSchedules(now = new Date()): Promise<ScheduleRunResult[]> {
  const companies = await prisma.company.findMany({
    select: { id: true, operatingTimeZone: true },
  });
  const results: ScheduleRunResult[] = [];

  for (const company of companies) {
    if (operatingHour(now, company.operatingTimeZone) < RUN_HOUR) continue;
    const today = operatingToday(now, company.operatingTimeZone);

    const due = await prisma.reportSchedule.findMany({
      where: { companyId: company.id, isPaused: false, nextRunDate: { lte: today } },
      orderBy: { nextRunDate: "asc" },
    });

    for (const schedule of due) {
      const dates = dueDates(schedule, today);
      let current = schedule;
      for (const [index, scheduledDate] of dates.entries()) {
        const last = index === dates.length - 1;
        if (!last) {
          const reason = "Missed — a more recent run covers it.";
          const claimed = await claim(current, scheduledDate, { status: "SKIPPED", reason });
          results.push({
            scheduleId: schedule.id,
            scheduledDate: isoDate(scheduledDate),
            status: claimed ? "SKIPPED" : "ALREADY_RUN",
            reason: claimed ? reason : undefined,
          });
        } else {
          results.push(await runSchedule({ schedule: current, scheduledDate, today }));
        }
        // The claim moved nextRunDate on; the in-memory copy has to follow or
        // the next claim would compute its successor from a stale date.
        current = { ...current, nextRunDate: occurrenceAfter(toSchedule(current), scheduledDate) };
      }
    }
  }

  return results;
}

/** "Send now" — the same email to the same people, outside the schedule. */
export async function sendScheduleNow(options: {
  scheduleId: string;
  companyId: string;
  userId?: string | null;
  today: Date;
}): Promise<ScheduleRunResult> {
  const schedule = await prisma.reportSchedule.findFirstOrThrow({
    where: { id: options.scheduleId, companyId: options.companyId },
  });
  const base = { scheduleId: schedule.id, scheduledDate: isoDate(options.today) };

  const skip = await skipReason(schedule);
  if (skip) return { ...base, status: "SKIPPED", reason: skip };

  // No claim row: a manual send is somebody pressing a button, and pressing
  // it twice is their decision, not a double-fire of the cron. It is still
  // recorded — in the email log, like every other send.
  try {
    const built = await buildScheduleEmail({ schedule, today: options.today });
    const sent = await sendEmail({
      companyId: schedule.companyId,
      email: built.email,
      userId: options.userId,
    });
    return {
      ...base,
      status: sent.status,
      reason: sent.error ?? undefined,
      emailLogId: sent.emailLogId,
    };
  } catch (error) {
    return { ...base, status: "FAILED", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** How a run's outcome reads on the schedule screen. */
export const RUN_STATUS_LABELS = {
  SENT: "Sent",
  FAILED: "Failed",
  SKIPPED: "Skipped",
} as const;
