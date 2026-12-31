import { profitLossColumnsXlsx } from "@/lib/reports/profit-loss-columns-export";

/**
 * The monthly P&L as a workbook: the same columns the screen shows, in the
 * same order, with every figure a number the spreadsheet can add up.
 */
export async function GET(request: Request) {
  return profitLossColumnsXlsx(request, "month");
}
