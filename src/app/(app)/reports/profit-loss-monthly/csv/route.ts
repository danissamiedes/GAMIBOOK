import { profitLossColumnsCsv } from "@/lib/reports/profit-loss-columns-export";

/**
 * The monthly P&L as a spreadsheet: the same columns the screen shows, in the
 * same order, so a total typed into a workbook next to it lines up.
 */
export async function GET(request: Request) {
  return profitLossColumnsCsv(request, "month");
}
