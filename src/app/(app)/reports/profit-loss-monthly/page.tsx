import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { profitAndLossByPeriod } from "@/lib/reports/profit-loss-by-period";
import { formatAccountingDate, isoDate, today } from "@/lib/dates";
import { reportRange } from "@/lib/reports/report-range";
import { EmptyState, PageHeader } from "@/components/ui";
import { ReportControls } from "@/components/report-controls";
import { ProfitLossColumns } from "@/components/profit-loss-columns";

export const metadata = { title: pageTitle("Profit & Loss by month") };

/**
 * Profit & Loss by month (SPEC §12.1).
 *
 * The same report as Profit & Loss, one column per month with the period total
 * on the right. The table itself is shared with P&L by day; all this page
 * decides is the period and the wording.
 */
export default async function ProfitLossMonthlyPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  const params = await searchParams;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const period = await reportRange(
    scope.companyId,
    params,
    today(),
    company.fiscalYearStartMonth,
  );
  const { from, to } = period;

  const report = await profitAndLossByPeriod({ companyId: scope.companyId, from, to });
  const query = `from=${isoDate(from)}&to=${isoDate(to)}`;
  const empty = report.sections.every((section) => section.rows.length === 0);

  return (
    <>
      <PageHeader
        title="Profit & Loss by month"
        description={`${company.name} · ${formatAccountingDate(from)} to ${formatAccountingDate(
          to,
        )} · accrual basis · ${company.baseCurrency}`}
      />

      <ReportControls
        periodKey={period.key}
        from={isoDate(from)}
        to={isoDate(to)}
        excelHref={`/reports/profit-loss-monthly/xlsx?${query}`}
        pdfHref={`/reports/profit-loss-monthly/pdf?${query}`}
      />

      {empty ? (
        <EmptyState title="Nothing posted in this period" />
      ) : (
        <ProfitLossColumns report={report} currency={company.baseCurrency} />
      )}
    </>
  );
}
