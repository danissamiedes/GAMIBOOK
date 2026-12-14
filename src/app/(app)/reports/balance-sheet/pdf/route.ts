import { sectionScope } from "@/lib/session-scope";
import { buildReportDocument, renderReportDocument } from "@/lib/reports/documents";
import { parseAccountingDate, today } from "@/lib/dates";

export async function GET(request: Request) {
  const scope = await sectionScope("REPORTS");
  const url = new URL(request.url);
  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();

  // The layout lives in @/lib/reports/documents so this button and a
  // scheduled email cannot drift apart.
  const document = await buildReportDocument("BALANCE_SHEET", {
    companyId: scope.companyId,
    window: { from: asOf, to: asOf },
  });
  const bytes = await renderReportDocument(scope.companyId, document);

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${document.filename}"`,
    },
  });
}
