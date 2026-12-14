import { randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { postJournalEntry } from "@/lib/ledger/post";
import { isoDate } from "@/lib/dates";
import { buildReportDocument } from "@/lib/reports/documents";
import {
  buildScheduleEmail,
  cadenceLabel,
  dueDates,
  firstRunDate,
  invalidAddresses,
  orderedReports,
  parseAddresses,
  runReportSchedules,
  sendScheduleNow,
} from "@/lib/reports/schedules";
import { makeCompanyWithChart, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

const at = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));

/** 08:00 on the given day, which is past the 06:00 run hour. */
const morningIn = (date: Date) => new Date(date.getTime() + 8 * 3_600_000);

describe("scheduled report emails — the parts with no database in the way", () => {
  it("reads addresses however they were typed, and drops repeats", () => {
    expect(
      parseAddresses("owner@example.com, accountant@example.com\nOWNER@example.com;  "),
    ).toEqual(["owner@example.com", "accountant@example.com"]);
    expect(parseAddresses(null)).toEqual([]);
  });

  it("names the things that are not addresses", () => {
    expect(invalidAddresses(["a@b.co", "nope", "also@bad", "x@y.z"])).toEqual(["nope", "also@bad"]);
  });

  it("puts the reports in statement order whatever order they were saved in", () => {
    expect(orderedReports(["AP_AGING", "BALANCE_SHEET", "PROFIT_LOSS"])).toEqual([
      "PROFIT_LOSS",
      "BALANCE_SHEET",
      "AP_AGING",
    ]);
  });

  it("describes its own cadence", () => {
    expect(
      cadenceLabel({
        frequency: "MONTHLY",
        startDate: at(2026, 3, 15),
        dayOfMonth: 1,
        dayOfWeek: null,
        monthOfYear: null,
      }),
    ).toBe("Monthly on the 1st");
    expect(
      cadenceLabel({
        frequency: "BIWEEKLY",
        startDate: at(2026, 3, 2),
        dayOfMonth: null,
        dayOfWeek: null,
        monthOfYear: null,
      }),
    ).toBe("Every other Monday");
  });

  it("starts on or after the start date, never before it", () => {
    expect(
      isoDate(
        firstRunDate({
          frequency: "MONTHLY",
          startDate: at(2026, 3, 15),
          dayOfMonth: 1,
          dayOfWeek: null,
          monthOfYear: null,
        }),
      ),
      // The 1st of March is behind us; the first run is the 1st of April.
    ).toBe("2026-04-01");
  });

  it("lists every date a dormant schedule owes, and stops at the end date", () => {
    const schedule = {
      frequency: "MONTHLY" as const,
      startDate: at(2026, 1, 1),
      dayOfMonth: 1,
      dayOfWeek: null,
      monthOfYear: null,
      nextRunDate: at(2026, 1, 1),
      endDate: null,
    };
    expect(dueDates(schedule, at(2026, 4, 15)).map(isoDate)).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
    ]);
    expect(
      dueDates({ ...schedule, endDate: at(2026, 2, 20) }, at(2026, 4, 15)).map(isoDate),
    ).toEqual(["2026-01-01", "2026-02-01"]);
  });
});

describe("scheduled report emails — sending", () => {
  let fixture: Fixture;

  beforeAll(() => {
    process.env.EMAIL_DRY_RUN = "true";
    process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  });

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Schedule Co", "PHP");
    await prisma.company.update({
      where: { id: fixture.company.id },
      data: { operatingTimeZone: "UTC", fiscalYearStartMonth: 1 },
    });

    // Something to report on: a sale and a cost, both in November 2026.
    await postJournalEntry({
      companyId: fixture.company.id,
      date: at(2026, 11, 10),
      memo: "Sale",
      sourceType: "MANUAL",
      role: "OWNER",
      lines: [
        { accountId: fixture.code("1000").id, debit: "1000.00", credit: "0" },
        { accountId: fixture.code("4000").id, debit: "0", credit: "1000.00" },
      ],
    });
  });

  const makeSchedule = (overrides: Record<string, unknown> = {}) =>
    prisma.reportSchedule.create({
      data: {
        companyId: fixture.company.id,
        name: "Monthly pack",
        reports: ["PROFIT_LOSS", "BALANCE_SHEET"],
        periodKey: "lastMonth",
        frequency: "MONTHLY",
        dayOfMonth: 1,
        startDate: at(2026, 12, 1),
        nextRunDate: at(2026, 12, 1),
        toAddresses: ["owner@example.com"],
        ccAddresses: ["accountant@example.com"],
        ...overrides,
      },
    });

  it("writes the headline figures into the body and attaches a PDF per report", async () => {
    const schedule = await makeSchedule();
    const built = await buildScheduleEmail({ schedule, today: at(2026, 12, 1) });

    expect(built.window.from).toEqual(at(2026, 11, 1));
    expect(built.window.to).toEqual(at(2026, 11, 30));
    expect(built.email.to).toEqual(["owner@example.com"]);
    expect(built.email.cc).toEqual(["accountant@example.com"]);
    expect(built.email.subject).toContain("Schedule Co");
    expect(built.email.subject).toContain("Last month (11/01/2026 to 11/30/2026)");

    // The figures are in the message, not only in the attachment.
    expect(built.email.body).toContain("PROFIT & LOSS");
    expect(built.email.body).toContain("Net income");
    expect(built.email.body).toContain("PHP 1,000.00");
    expect(built.email.body).toContain("BALANCE SHEET");
    expect(built.email.body).toContain("Total assets");

    expect(built.email.attachments.map((file) => file.filename)).toEqual([
      "ProfitAndLoss-2026-11-01-to-2026-11-30.pdf",
      "BalanceSheet-2026-11-30.pdf",
    ]);
    for (const file of built.email.attachments) {
      expect(file.content.subarray(0, 4).toString()).toBe("%PDF");
    }
  });

  it("sends once, advances the schedule, and will not send the same date twice", async () => {
    const schedule = await makeSchedule();

    const first = await runReportSchedules(morningIn(at(2026, 12, 1)));
    expect(first).toEqual([
      expect.objectContaining({ scheduleId: schedule.id, scheduledDate: "2026-12-01", status: "SENT" }),
    ]);

    const after = await prisma.reportSchedule.findFirstOrThrow({ where: { id: schedule.id } });
    expect(isoDate(after.nextRunDate)).toBe("2027-01-01");
    expect(isoDate(after.lastRunDate!)).toBe("2026-12-01");

    // A second pass on the same day has nothing due at all.
    expect(await runReportSchedules(morningIn(at(2026, 12, 1)))).toEqual([]);

    // And even rewound by hand, the claimed date cannot go out again.
    await prisma.reportSchedule.update({
      where: { id: schedule.id },
      data: { nextRunDate: at(2026, 12, 1) },
    });
    const again = await runReportSchedules(morningIn(at(2026, 12, 1)));
    expect(again[0].status).toBe("ALREADY_RUN");

    expect(await prisma.emailLog.count({ where: { companyId: fixture.company.id } })).toBe(1);
    expect(await prisma.reportScheduleRun.count({ where: { scheduleId: schedule.id } })).toBe(1);
  });

  it("leaves a company alone until six in the morning", async () => {
    await makeSchedule();
    // 03:00 UTC on the due date, in a company operating on UTC.
    expect(await runReportSchedules(new Date(Date.UTC(2026, 11, 1, 3)))).toEqual([]);
    expect(await prisma.emailLog.count()).toBe(0);
  });

  it("sends only the most recent of several missed dates", async () => {
    // Dormant since September: the job was off, or the books were asleep.
    const schedule = await makeSchedule({
      startDate: at(2026, 9, 1),
      nextRunDate: at(2026, 9, 1),
    });

    const results = await runReportSchedules(morningIn(at(2026, 12, 1)));
    expect(results.map((result) => [result.scheduledDate, result.status])).toEqual([
      ["2026-09-01", "SKIPPED"],
      ["2026-10-01", "SKIPPED"],
      ["2026-11-01", "SKIPPED"],
      ["2026-12-01", "SENT"],
    ]);
    // One email, not four.
    expect(await prisma.emailLog.count({ where: { companyId: fixture.company.id } })).toBe(1);
    expect(isoDate((await prisma.reportSchedule.findFirstOrThrow({ where: { id: schedule.id } })).nextRunDate)).toBe(
      "2027-01-01",
    );
  });

  it("records why nothing was sent, and still moves on", async () => {
    const schedule = await makeSchedule({ toAddresses: [] });

    const results = await runReportSchedules(morningIn(at(2026, 12, 1)));
    expect(results[0]).toMatchObject({ status: "SKIPPED", reason: "No recipients on the schedule." });
    expect(await prisma.emailLog.count()).toBe(0);
    expect(
      isoDate((await prisma.reportSchedule.findFirstOrThrow({ where: { id: schedule.id } })).nextRunDate),
    ).toBe("2027-01-01");
  });

  it("skips a paused schedule entirely", async () => {
    await makeSchedule({ isPaused: true });
    expect(await runReportSchedules(morningIn(at(2026, 12, 1)))).toEqual([]);
  });

  it("stops itself once it is past its end date", async () => {
    const schedule = await makeSchedule({ endDate: at(2026, 12, 15) });
    await runReportSchedules(morningIn(at(2026, 12, 1)));
    const after = await prisma.reportSchedule.findFirstOrThrow({ where: { id: schedule.id } });
    // January is beyond the end date, so there is nothing left to wait for.
    expect(after.isPaused).toBe(true);
    expect(isoDate(after.nextRunDate)).toBe("2027-01-01");
  });

  it("sends by hand without claiming a scheduled date", async () => {
    const schedule = await makeSchedule();

    const result = await sendScheduleNow({
      scheduleId: schedule.id,
      companyId: fixture.company.id,
      today: at(2026, 12, 1),
    });
    expect(result.status).toBe("SENT");
    expect(await prisma.emailLog.count({ where: { companyId: fixture.company.id } })).toBe(1);
    // The schedule itself has not moved: pressing the button is not a run.
    const after = await prisma.reportSchedule.findFirstOrThrow({ where: { id: schedule.id } });
    expect(isoDate(after.nextRunDate)).toBe("2026-12-01");
    expect(after.lastRunDate).toBeNull();

    // And the scheduled run still happens, with its own email.
    await runReportSchedules(morningIn(at(2026, 12, 1)));
    expect(await prisma.emailLog.count({ where: { companyId: fixture.company.id } })).toBe(2);
  });

  it("keeps an A/P aging export inside the viewer's own side of payables", async () => {
    // Both documents are drawn from the same ledger; the filtered one must say
    // so rather than claiming a tie-out it did not check.
    const everything = await buildReportDocument("AP_AGING", {
      companyId: fixture.company.id,
      window: { from: at(2026, 11, 1), to: at(2026, 11, 30) },
    });
    const consultants = await buildReportDocument("AP_AGING", {
      companyId: fixture.company.id,
      window: { from: at(2026, 11, 1), to: at(2026, 11, 30) },
      vendorKind: "CONSULTANT",
    });
    expect(everything.subtitle).not.toContain("only");
    expect(consultants.subtitle).toContain("consultants only");
    expect(consultants.pdf.note).toBeUndefined();
  });
});
