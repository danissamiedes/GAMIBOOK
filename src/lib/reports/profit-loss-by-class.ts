import type { AccountSubtype, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalBalance } from "@/lib/ledger/accounts";
import { classLabel } from "@/lib/classes/classes";
import { money, type Money } from "@/lib/money";
import type { PlSection } from "./profit-loss";
import { withParentsOfVisible } from "./tree";

/**
 * Profit & Loss by class (SPEC §12.1 extension).
 *
 * The same accrual-basis figures as the standard P&L, cut into one column per
 * class with the period total beside them. What it is for is which part of the
 * business earned and spent what: one property against another, a branch
 * against the rest, a project against the year it ran in.
 *
 * Four things it is careful about.
 *
 * **The total ties to the ordinary P&L, always.** The Total column is the sum
 * of the class columns and the Unclassified one, and every line in the period
 * lands in exactly one of them. There is no coding mistake that can make this
 * report disagree with the P&L for the same dates: a line with no class is not
 * dropped, it is counted under Unclassified, which is the whole reason that
 * column exists rather than being hidden as untidy.
 *
 * **Unclassified is shown whenever it is not zero.** A report that quietly
 * omitted it would tie to nothing, and the first question anyone asks of a
 * class report is "what is missing from it".
 *
 * **A class with nothing in the period gets no column.** A retired branch
 * should not widen every month's report with a column of zeros; it reappears
 * the moment the dates include something it was coded to.
 *
 * **One scan, not one per column.** A grouped query over the period, joined to
 * the accounts in SQL, rather than a `balancesByAccount` call per class — this
 * is a report someone opens on a full year with half a dozen classes.
 */

export type ClassColumn = {
  /** Null for the Unclassified column. */
  classId: string | null;
  label: string;
};

/** A figure across the classes, and its total. The total is summed, never re-queried. */
export type ClassSeries = {
  /** One figure per column, in the report's own column order. */
  columns: Money[];
  total: Money;
};

export type ClassRow = ClassSeries & {
  accountId: string;
  code: string;
  name: string;
  subtype: AccountSubtype;
  /** Its parent account, for the sub-account grouping on the report. */
  parentId: string | null;
};

export type ClassSection = ClassSeries & {
  key: PlSection["key"];
  label: string;
  rows: ClassRow[];
};

export type ProfitAndLossByClass = {
  from: Date;
  to: Date;
  columns: ClassColumn[];
  sections: ClassSection[];
  income: ClassSeries;
  costOfSales: ClassSeries;
  grossProfit: ClassSeries;
  expenses: ClassSeries;
  operatingIncome: ClassSeries;
  otherIncome: ClassSeries;
  otherExpense: ClassSeries;
  netIncome: ClassSeries;
  /** True when this book has no classes at all, so the page can say so. */
  noClasses: boolean;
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

/** The column an unclassified line falls in. Named, not blank. */
export const UNCLASSIFIED_LABEL = "Unclassified";

const zeros = (count: number) => Array.from({ length: count }, () => money(0));

const seriesOf = (amounts: Money[]): ClassSeries => ({
  columns: amounts,
  total: amounts.reduce<Money>((total, amount) => total.plus(amount), money(0)),
});

/** Element-wise across two series of the same length. */
const combine = (
  a: ClassSeries,
  b: ClassSeries,
  op: (x: Money, y: Money) => Money,
): ClassSeries => seriesOf(a.columns.map((amount, index) => op(amount, b.columns[index])));

export async function profitAndLossByClass(options: {
  companyId: string;
  from: Date;
  to: Date;
  includeZeroRows?: boolean;
}): Promise<ProfitAndLossByClass> {
  const [accounts, classes, rows] = await Promise.all([
    prisma.account.findMany({
      where: { companyId: options.companyId, type: { in: ["INCOME", "EXPENSE"] } },
      orderBy: { code: "asc" },
    }),
    prisma.class.findMany({
      where: { companyId: options.companyId },
      orderBy: [{ code: "asc" }, { name: "asc" }],
      select: { id: true, name: true, code: true },
    }),
    prisma.$queryRaw<
      {
        accountId: string;
        classId: string | null;
        debit: Prisma.Decimal;
        credit: Prisma.Decimal;
      }[]
    >`
      SELECT l."accountId" AS "accountId",
             l."classId"   AS "classId",
             SUM(l."debit")  AS debit,
             SUM(l."credit") AS credit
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

  // Which columns the period earns. A class nobody coded to in these dates is
  // left out; Unclassified appears only when something actually is.
  const used = new Set(rows.map((row) => row.classId));
  const columns: ClassColumn[] = classes
    .filter((item) => used.has(item.id))
    .map((item) => ({ classId: item.id, label: classLabel(item) }));
  if (used.has(null)) {
    // Last of the class columns and before the total, which is where the eye
    // looks for "and the rest".
    columns.push({ classId: null, label: UNCLASSIFIED_LABEL });
  }

  const columnOf = new Map(columns.map((column, index) => [column.classId, index]));

  const byAccount = new Map<string, Money[]>();
  for (const row of rows) {
    const index = columnOf.get(row.classId);
    if (index === undefined) continue;
    const amounts = byAccount.get(row.accountId) ?? zeros(columns.length);
    amounts[index] = amounts[index].plus(money(row.debit).minus(money(row.credit)));
    byAccount.set(row.accountId, amounts);
  }

  const all: ClassRow[] = accounts.map((account) => {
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

  // A parent whose own figure is nil in every column is kept when a child of
  // it survived: otherwise its children flatten and the subtotal goes with it.
  const visible = withParentsOfVisible(
    all,
    all.filter(
      (row) => options.includeZeroRows || row.columns.some((amount) => !amount.isZero()),
    ),
  );

  const sections: ClassSection[] = (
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

  const find = (key: PlSection["key"]): ClassSeries =>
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
    noClasses: classes.length === 0,
  };
}
