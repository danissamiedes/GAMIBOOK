import { profitLossColumnsPdf } from "@/lib/reports/profit-loss-columns-export";

/** The monthly P&L as a PDF (SPEC §12.1). */
export async function GET(request: Request) {
  return profitLossColumnsPdf(request, "month");
}
