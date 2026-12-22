import type { Prisma } from "@prisma/client";
import { accountingDate } from "@/lib/ledger/post";
import { resolvePeriod, type ResolvedPeriod } from "@/lib/reports/date-filter";

/**
 * What the expenses list is narrowed to, read once (SPEC §8.2, §12).
 *
 * The screen and its spreadsheet share this, because an export that quietly
 * ignores the filters above the list is how somebody sends a client a year of
 * expenses when they meant to send a month.
 *
 * Dates go through the same period resolver every other screen uses, so
 * "Last month" means the same dates here as on a report.
 */
export type ExpenseFilterParams = {
  tab?: string;
  period?: string;
  from?: string;
  to?: string;
  vendorId?: string;
};

export function expenseFilters(
  params: ExpenseFilterParams,
  scopeWhere: Prisma.ExpenseWhereInput,
  now: Date,
  fiscalYearStartMonth: number,
): {
  kind: "DIRECT" | "BILL";
  period: ResolvedPeriod;
  vendorId: string;
  where: Prisma.ExpenseWhereInput;
} {
  const kind = params.tab === "bill" ? "BILL" : "DIRECT";
  const period = resolvePeriod(params, now, fiscalYearStartMonth);
  const vendorId = String(params.vendorId || "");

  return {
    kind,
    period,
    vendorId,
    where: {
      ...scopeWhere,
      kind,
      // Regular vendors only: a consultant's bill belongs to the Consultants
      // section, and this section must not see consultant information at all.
      // Narrowing to one vendor narrows within that, never past it.
      ...(vendorId
        ? { vendorId, vendor: { kind: "REGULAR" as const } }
        : { OR: [{ vendorId: null }, { vendor: { kind: "REGULAR" as const } }] }),
      ...(period.from || period.to
        ? {
            date: {
              ...(period.from ? { gte: accountingDate(period.from) } : {}),
              ...(period.to ? { lte: accountingDate(period.to) } : {}),
            },
          }
        : {}),
    },
  };
}

/** The filters as a query string, for a link that must keep them. */
export function filterQuery(params: ExpenseFilterParams): string {
  const query = new URLSearchParams();
  query.set("tab", params.tab === "bill" ? "bill" : "direct");
  for (const key of ["period", "from", "to", "vendorId"] as const) {
    if (params[key]) query.set(key, String(params[key]));
  }
  return query.toString();
}
