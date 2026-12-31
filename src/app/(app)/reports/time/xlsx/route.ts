import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { timesheet } from "@/lib/time/report";
import { formatDuration, weekBounds, zoneAbbreviation } from "@/lib/time/zone";
import { xlsxResponse, type SheetRow } from "@/lib/reports/xlsx";

/**
 * The timesheet as a workbook: a column a day, hours as numbers so they can
 * be added, and the readable h:mm beside the total.
 */
export async function GET(request: Request) {
  const scope = await sectionScope("CONSULTANTS");
  const url = new URL(request.url);

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const zone = company.timeClockTimeZone;
  const thisWeek = weekBounds(new Date(), zone);
  const fromDayKey = url.searchParams.get("from") ?? thisWeek.dayKeys[0];
  const toDayKey = url.searchParams.get("to") ?? thisWeek.dayKeys[6];

  const sheet = await timesheet({
    companyId: scope.companyId,
    timeZone: zone,
    fromDayKey,
    toDayKey,
  });

  const hours = (minutes: number) => (minutes === 0 ? null : Number((minutes / 60).toFixed(2)));

  const rows: SheetRow[] = sheet.rows.map((row) => ({
    cells: [
      row.consultantName,
      ...sheet.dayKeys.map((dayKey) => hours(row.cells.get(dayKey)?.minutes ?? 0)),
      hours(row.totalMinutes),
      formatDuration(row.totalMinutes),
    ],
  }));
  rows.push({
    cells: [
      "Total",
      ...sheet.dayKeys.map((dayKey) => hours(sheet.dayTotals.get(dayKey) ?? 0)),
      hours(sheet.totalMinutes),
      formatDuration(sheet.totalMinutes),
    ],
    style: "total",
  });

  return xlsxResponse(
    {
      name: "Time",
      title: company.name,
      subtitles: [
        "Time report",
        `${fromDayKey} to ${toDayKey}`,
        `All times ${zoneAbbreviation(new Date(), zone)} (${zone})`,
      ],
      columns: [
        { label: "Consultant", kind: "text", width: 28 },
        ...sheet.dayKeys.map((dayKey) => ({ label: dayKey, kind: "number" as const })),
        { label: "Total hours", kind: "number" as const },
        { label: "Total", kind: "text" as const, width: 10, align: "right" as const },
      ],
      landscape: true,
      rows,
    },
    `TimeReport-${fromDayKey}-to-${toDayKey}.xlsx`,
  );
}
