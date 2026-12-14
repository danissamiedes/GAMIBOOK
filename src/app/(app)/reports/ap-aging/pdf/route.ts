import { apAgingAccess } from "@/lib/payables/aging-access";
import { buildReportDocument, renderReportDocument } from "@/lib/reports/documents";
import { parseAccountingDate, today } from "@/lib/dates";

export async function GET(request: Request) {
  const url = new URL(request.url);
  // The viewer's own sections decide which side they get, exactly as on the
  // page — an export is not a way around a section.
  const access = await apAgingAccess(url.searchParams.get("kind"));
  if (!access) return new Response("No access to payables aging.", { status: 403 });

  const asOf = parseAccountingDate(url.searchParams.get("asOf") ?? "") ?? today();

  const document = await buildReportDocument("AP_AGING", {
    companyId: access.companyId,
    window: { from: asOf, to: asOf },
    vendorKind: access.kind,
  });
  const bytes = await renderReportDocument(access.companyId, document);

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${document.filename}"`,
    },
  });
}
