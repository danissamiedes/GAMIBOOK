import { sectionScope } from "@/lib/session-scope";
import { customerTransactionsExport } from "@/lib/parties/export";

/** This customer's transactions, as a spreadsheet (SPEC §6). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const scope = await sectionScope("SALES");
  const { id } = await params;
  return customerTransactionsExport({ scope, customerId: id, url: request.url });
}
