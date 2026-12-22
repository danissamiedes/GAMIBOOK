import type { AccountSubtype, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalBalance } from "@/lib/ledger/accounts";
import { money, type Money } from "@/lib/money";
import type { PlSection } from "./profit-loss";
import { withParentsOfVisible } from "./tree";

/**
 * Profit & Loss in columns (SPEC §12.1).
 *
 * The same accrual-basis figures as the standard P&L, cut into one column per
 * month or per day with the period total beside them. By month, what it is for
 * is the shape of a year rather than its size: a rent line that doubles in
 * March, a fee that stopped in June. By day, it is the shape of a week: which
 * days carry a studio, what a Monday looks like against a Saturday.
 *
 * Three things it is careful about.
 *
 * **The columns are the periods actually covered**, not whole ones assumed
 * from the endpoints. A month starting on the 15th has a first column running
 * from the 15th, and its header says so — otherwise the first column quietly
 * claims to be a month it only half is, and the columns no longer sum to the
 * total. Days are never partial, so by day this never arises.
 *
 * **Every day in the range gets a column, posted to or not.** The table is a
 * calendar: a quiet week should look quiet. Dropping the empty days would
 * narrow the table at the cost of making a gap invisible, and columns that are
 * not consecutive dates cannot be read across.
 *
 * **One scan, not one per column.** Twelve `balancesByAccount` calls would give
 * the same answer and read more like the rest of the reports, but this is a
 * report someone opens on a full year: one grouped query beats twelve
 * sequential ones. The types are joined in SQL so the database does not hand
 * back every line in the year.
 */

/** How wide one column is. */
export type Grain = "month" | "day";

export type PeriodColumn = {
  /** Inclusive. The first column starts at the report's own `from`. */
  from: Date;
  /** Inclusive. The last column ends at the report's own `to`. */
  to: Date;
  /** "Aug 2026", or "Aug 1–15, 2026" when the column is a part month. */
  label: string;
  /** Whether this column covers its whole calendar month. */
  whole: boolean;
};

/** A figure across the columns, and its total. The total is summed, never re-queried. */
export type Series = {
  columns: Money[];
  total: Money;
};

export type PeriodRow = Series & {
  accountId: string;
  code: string;
  name: string;
  subtype: AccountSubtype;
  /** Its parent account, for the sub-account grouping on the report. */
  parentId: string | null;
};

export type PeriodSection = Series & {
  key: PlSection["key"];
  label: string;
  rows: PeriodRow[];
};

export type ProfitAndLossByPeriod = {
  from: Date;
  to: Date;
  columns: PeriodColumn[];
  sections: PeriodSection[];
  income: Series;
  costOfSales: Series;
  grossProfit: Series;
  expenses: Series;
  operatingIncome: Series;
  otherIncome: Series;
  otherExpense: Series;
  netIncome: Series;
};

const SUBTYPE_SECTION: Partial<Record<AccountSubtype, PlSection["key"]>> = {
  INCOME: "INCOME",
  OTHER_INCOME: "OTHER_INCOME",
  COST_OF_SALES: "COST_OF_SALES",
  EXPENSE: "EXPENSES",
  OTHER_EXPENSE: "OTHER_EXPENSE",
};

const SECTION_LABELS: Record<PlSection["key"], string> = {
  INCOME: "Income",
  COST_OF_SALES: "Cost of sales",
  EXPENSES: "Expenses",
  OTHER_INCOME: "Other income",
  OTHER_EXPENSE: "Other expense",
};

const MONTH_YEAR = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// "Tue, Dec 22". The weekday is the point of a daily column for a business
// whose week has a shape — a Saturday that outsells a Tuesday says so only if
// you can see which is which without counting back from the date.
const WEEKDAY = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const WEEKDAY_YEAR = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * The hard stop on how many columns a report may have.
 *
 * Not a limit anyone should meet by month — four hundred of those is thirty
 * years. By day it is reachable, which is why the pages check the range
 * themselves and say so rather than drawing a table whose columns stop
 * silently partway and whose total then disagrees with them.
 */
export const MAX_COLUMNS = 400;

/** How many day columns a range would need. */
export function dayCount(from: Date, to: Date): number {
  if (to < from) return 0;
  return Math.floor((to.getTime() - from.getTime()) / 86_400_000) + 1;
}

/** The columns a period covers, clipped to it at both ends. */
export function periodColumns(from: Date, to: Date, grain: Grain = "month"): PeriodColumn[] {
  if (to < from) return [];

  const columns: PeriodColumn[] = [];
  let cursor = new Date(from);
  // A day in December and one in January read the same as "Dec 31" and
  // "Jan 1". Across a year end they get the year; within one, the heading
  // above the table already says which year it is.
  const spansYears = from.getUTCFullYear() !== to.getUTCFullYear();

  while (cursor <= to && columns.length < MAX_COLUMNS) {
    if (grain === "day") {
      columns.push({
        from: new Date(cursor),
        to: new Date(cursor),
        label: spansYears ? WEEKDAY_YEAR.format(cursor) : WEEKDAY.format(cursor),
        // A day is never part of itself.
        whole: true,
      });
      cursor = new Date(cursor.getTime() + 86_400_000);
      continue;
    }

    const monthEnd = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0),
    );
    const monthStart = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1));
    const columnEnd = monthEnd < to ? monthEnd : to;
    const whole =
      cursor.getTime() === monthStart.getTime() && columnEnd.getTime() === monthEnd.getTime();

    columns.push({
      from: new Date(cursor),
      to: columnEnd,
      label: whole
        ? MONTH_YEAR.format(cursor)
        : `${DAY.format(cursor)}–${DAY.format(columnEnd)}, ${columnEnd.getUTCFullYear()}`,
      whole,
    });

    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }

  return columns;
}

const zeros = (count: number) => Array.from({ length: count }, () => money(0));

const seriesOf = (columns: Money[]): Series => ({
  columns,
  total: columns.reduce<Money>((total, amount) => total.plus(amount), money(0)),
});

/** Element-wise across two series of the same length. */
const combine = (a: Series, b: Series, op: (x: Money, y: Money) => Money): Series =>
  seriesOf(a.columns.map((amount, index) => op(amount, b.columns[index])));

export async function profitAndLossByPeriod(options: {
  companyId: string;
  from: Date;
  to: Date;
  grain?: Grain;
  includeZeroRows?: boolean;
}): Promise<ProfitAndLossByPeriod> {
  const grain = options.grain ?? "month";
  const columns = periodColumns(options.from, options.to, grain);

  const [accounts, rows] = await Promise.all([
    prisma.account.findMany({
      where: { companyId: options.companyId, type: { in: ["INCOME", "EXPENSE"] } },
      orderBy: { code: "asc" },
    }),
    prisma.$queryRaw<
      { accountId: string; bucket: Date; debit: Prisma.Decimal; credit: Prisma.Decimal }[]
    >`
      SELECT l."accountId"                        AS "accountId",
             date_trunc(${grain}, e."date")       AS bucket,
             SUM(l."debit")                       AS debit,
             SUM(l."credit")                      AS credit
      FROM "JournalLine" l
      JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
      JOIN "Account" a      ON a."id" = l."accountId"
      WHERE e."companyId" = ${options.companyId}
        AND e."date" >= ${options.from}::date
        AND e."date" <= ${options.to}::date
        AND a."type" IN ('INCOME', 'EXPENSE')
      GROUP BY 1, 2
    `,
  ]);

  // date_trunc gives the first of the month (or the day itself); the columns
  // are keyed the same way, so a part-month column still finds its bucket.
  const key = (date: Date) =>
    grain === "day"
      ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
      : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);

  const columnOf = new Map(columns.map((column, index) => [key(column.from), index]));

  const byAccount = new Map<string, Money[]>();
  for (const row of rows) {
    const index = columnOf.get(key(new Date(row.bucket)));
    if (index === undefined) continue;

    const amounts = byAccount.get(row.accountId) ?? zeros(columns.length);
    amounts[index] = amounts[index].plus(money(row.debit).minus(money(row.credit)));
    byAccount.set(row.accountId, amounts);
  }

  const all: PeriodRow[] = accounts.map((account) => {
    const net = byAccount.get(account.id) ?? zeros(columns.length);
    // Positive on the account's normal side, as everywhere else.
    const signed =
      normalBalance(account.type) === "DEBIT" ? net : net.map((amount) => amount.negated());
    return {
      accountId: account.id,
      code: account.code,
      name: account.name,
      subtype: account.subtype,
      parentId: account.parentId,
      ...seriesOf(signed),
    };
  });

  // A row with nothing in any column is noise on a twelve-column table. The
  // empty *columns* stay — see the note at the top — but an account that was
  // never touched in the whole period has nothing to say in any of them.
  // A parent whose own figure is nil in every column is kept when a child of
  // it survived: otherwise its children flatten and the subtotal goes with it.
  const visible = withParentsOfVisible(
    all,
    all.filter(
      (row) => options.includeZeroRows || row.columns.some((amount) => !amount.isZero()),
    ),
  );

  const sections: PeriodSection[] = (
    ["INCOME", "COST_OF_SALES", "EXPENSES", "OTHER_INCOME", "OTHER_EXPENSE"] as const
  ).map((key) => {
    const sectionRows = visible.filter((row) => SUBTYPE_SECTION[row.subtype] === key);
    return {
      key,
      label: SECTION_LABELS[key],
      rows: sectionRows,
      ...seriesOf(
        sectionRows.reduce<Money[]>(
          (totals, row) => totals.map((amount, index) => amount.plus(row.columns[index])),
          zeros(columns.length),
        ),
      ),
    };
  });

  const find = (key: PlSection["key"]): Series =>
    sections.find((section) => section.key === key) ?? seriesOf(zeros(columns.length));

  const income = find("INCOME");
  const costOfSales = find("COST_OF_SALES");
  const grossProfit = combine(income, costOfSales, (a, b) => a.minus(b));
  const expenses = find("EXPENSES");
  const operatingIncome = combine(grossProfit, expenses, (a, b) => a.minus(b));
  const otherIncome = find("OTHER_INCOME");
  const otherExpense = find("OTHER_EXPENSE");
  const netIncome = combine(
    combine(operatingIncome, otherIncome, (a, b) => a.plus(b)),
    otherExpense,
    (a, b) => a.minus(b),
  );

  return {
    from: options.from,
    to: options.to,
    columns,
    sections,
    income,
    costOfSales,
    grossProfit,
    expenses,
    operatingIncome,
    otherIncome,
    otherExpense,
    netIncome,
  };
}
