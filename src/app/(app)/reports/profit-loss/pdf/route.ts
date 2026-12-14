import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { buildReportDocument, renderReportDocument } from "@/lib/reports/documents";
import { fiscalYearStart, parseAccountingDate, today } from "@/lib/dates";

export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { fiscalYearStartMonth: true },
  });
  const to = parseAccountingDate(url.searchParams.get("to") ?? "") ?? today();
  const from =
    parseAccountingDate(url.searchParams.get("from") ?? "") ??
    fiscalYearStart(to, company.fiscalYearStartMonth);

  // The layout lives in @/lib/reports/documents so this button and a
  // scheduled email cannot drift apart.
  const document = await buildReportDocument("PROFIT_LOSS", {
    companyId: scope.companyId,
    window: { from, to },
  });
  const bytes = await renderReportDocument(scope.companyId, document);

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${document.filename}"`,
    },
  });
}
