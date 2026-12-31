import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import {
  dayCount,
  MAX_COLUMNS,
  profitAndLossByPeriod,
} from "@/lib/reports/profit-loss-by-period";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { reportRange } from "@/lib/reports/report-range";
import { Alert, EmptyState, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";
import { ProfitLossColumns } from "@/components/profit-loss-columns";

export const metadata = { title: pageTitle("Profit & Loss by day") };

const DAY_MS = 86_400_000;

/**
 * Profit & Loss by day (SPEC §12.1).
 *
 * The same report as Profit & Loss, one column per day. The table is shared
 * with P&L by month; what this page decides is the period, and that is the
 * whole of the difference between a report you can read and one you cannot.
 *
 * **It opens on the last seven days**, not on the financial year every other
 * report opens on. Three hundred and sixty-five columns is not a default, it
 * is a wait followed by a sideways scroll; a week is what somebody checking
 * daily figures came for. Every other period is still one click away, and a
 * period asked for in the URL is honoured whatever its length.
 *
 * **Every day gets a column, posted to or not.** The table is a calendar: a
 * quiet week should look quiet. Dropping empty days would narrow it at the
 * cost of making a gap invisible.
 */
export default async function ProfitLossDailyPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  const params = await searchParams;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const now = today();

  // Nothing asked for: the last seven days, ending today. The picker reads
  // "Custom dates" and shows them, because a control saying one thing while
  // the dates below it say another is worse than no control.
  const asked = Boolean(params.period || params.from || params.to);
  const period = asked
    ? await reportRange(scope.companyId, params, now, company.fiscalYearStartMonth)
    : {
        key: "custom" as const,
        from: new Date(now.getTime() - 6 * DAY_MS),
        to: now,
      };
  const { from, to } = period;

  const days = dayCount(from, to);
  const query = `from=${isoDate(from)}&to=${isoDate(to)}`;

  // Asked for more days than the report will draw. Saying so beats a table
  // whose columns stop partway and whose total then disagrees with them.
  if (days > MAX_COLUMNS) {
    return (
      <>
        <PageHeader
          title="Profit & Loss by day"
          description={`${company.name} · accrual basis · ${company.baseCurrency}`}
        />
        <ReportControls periodKey={period.key} from={isoDate(from)} to={isoDate(to)} />
        <Alert tone="info">
          {formatAccountingDate(from)} to {formatAccountingDate(to)} is {days} days, and a
          day-by-day P&amp;L is drawn up to {MAX_COLUMNS} columns. Pick a shorter period — or
          use Profit &amp; Loss by month, which covers any length.
        </Alert>
      </>
    );
  }

  const report = await profitAndLossByPeriod({
    companyId: scope.companyId,
    from,
    to,
    grain: "day",
  });
  const empty = report.sections.every((section) => section.rows.length === 0);

  return (
    <>
      <PageHeader
        title="Profit & Loss by day"
        description={`${company.name} · ${formatAccountingDate(from)} to ${formatAccountingDate(
          to,
        )} · accrual basis · ${company.baseCurrency}`}
      />

      <ReportControls
        periodKey={period.key}
        from={isoDate(from)}
        to={isoDate(to)}
        excelHref={`/reports/profit-loss-daily/xlsx?${query}`}
        pdfHref={`/reports/profit-loss-daily/pdf?${query}`}
      />

      {empty ? (
        <EmptyState title="Nothing posted in this period" />
      ) : (
        <ProfitLossColumns report={report} currency={company.baseCurrency} />
      )}
    </>
  );
}
