import { rollUp, type TreeNode } from "@/lib/ledger/account-tree";
import { money, type Money } from "@/lib/money";

/**
 * Sub-accounts on the reports.
 *
 * `src/lib/ledger/account-tree.ts` holds the rules; this file is the thin
 * layer the statements share, so the P&L (both views), the balance sheet and
 * the trial balance indent and subtotal the same way on screen, in CSV and in
 * PDF.
 *
 * Each function returns the lines a report prints, in order: a parent's own
 * figure, then its sub-accounts, then one more line repeating the parent with
 * `total` set. A line with a `total` is the roll-up; every other line is an
 * account.
 *
 * None of this changes a figure. The report libraries still return flat lists
 * and still total them the same way, so a section total, `Total assets` and
 * the balance check are byte-identical to what they were before sub-accounts
 * existed. All that happens here is ordering and an extra, clearly labelled
 * line.
 */

/** The least a row needs for the tree: who it is, how it sorts, whose it is. */
type Placed = { accountId: string; code: string; parentId: string | null };

export type AmountNode<T> = TreeNode<T> & {
  /** Set on the roll-up line only: the parent's own figure plus its children's. */
  total: Money | null;
};

/** P&L and balance-sheet rows: one figure per account. */
export function amountTree<T extends Placed & { amount: Money }>(rows: T[]): AmountNode<T>[] {
  return rollUp(
    rows,
    (row) => row.amount,
    (a, b) => a.plus(b),
  );
}

export type Sides = { debit: Money; credit: Money };

export type SidesNode<T> = TreeNode<T> & { total: Sides | null };

/**
 * Trial-balance rows: a debit column and a credit column.
 *
 * The roll-up is netted before it is printed. A parent holding 100 debit with
 * a child holding 40 credit is 60 on the debit side, not "100 debit and 40
 * credit" on one subtotal line — a trial balance states each account on one
 * side, and a subtotal that states both at once reads as two accounts.
 */
export function sidesTree<T extends Placed & Sides>(rows: T[]): SidesNode<T>[] {
  return rollUp<T, Sides>(
    rows,
    (row) => ({ debit: row.debit, credit: row.credit }),
    (a, b) => ({ debit: a.debit.plus(b.debit), credit: a.credit.plus(b.credit) }),
  ).map((node) => {
    if (!node.total) return node;
    const net = node.total.debit.minus(node.total.credit);
    return {
      ...node,
      total: {
        debit: net.isPositive() ? net : money(0),
        credit: net.isNegative() ? net.negated() : money(0),
      },
    };
  });
}

/**
 * The trial balance as one table, grouped by account type.
 *
 * The rows arrive sorted by type and then code, and that order is the report:
 * assets, then liabilities, then equity, income and expenses. Tree order sorts
 * by code, so it is applied inside each type rather than across the whole
 * list, and the types keep the order they came in.
 */
export function typedSidesTree<T extends Placed & Sides & { type: string }>(
  rows: T[],
): SidesNode<T>[] {
  const types = [...new Set(rows.map((row) => row.type))];
  return types.flatMap((type) => sidesTree(rows.filter((row) => row.type === type)));
}

export type Series = { months: Money[]; total: Money };

export type SeriesNode<T> = TreeNode<T> & { total: Series | null };

/**
 * The monthly P&L: a column per month and a period total.
 *
 * The months are added element-wise and the period total with them, rather
 * than re-summed from the months, so the roll-up line adds up across as well
 * as down — the same invariant the report itself keeps.
 */
export function seriesTree<T extends Placed & Series>(rows: T[]): SeriesNode<T>[] {
  return rollUp<T, Series>(
    rows,
    (row) => ({ months: row.months, total: row.total }),
    (a, b) => ({
      months: a.months.map((amount, index) => amount.plus(b.months[index])),
      total: a.total.plus(b.total),
    }),
  );
}

/** `Total 6000 Payroll` — the label every renderer puts on a roll-up line. */
export function totalLabel(row: { code: string; name: string }): string {
  return `Total ${row.code} ${row.name}`;
}

export type Columns = { columns: Money[]; total: Money };

export type ColumnsNode<T> = TreeNode<T> & { total: Columns | null };

/**
 * The P&L by class: a column per class and a period total.
 *
 * The same shape as `seriesTree` and for the same reason — the columns are
 * added element-wise and the total with them, so a roll-up line adds up across
 * as well as down. Separate from it only because the two reports name their
 * figures differently: a month is a period, a class is not, and calling a
 * class column a month in the types would be the kind of small lie that
 * eventually puts a date range on a branch.
 */
export function columnsTree<T extends Placed & Columns>(rows: T[]): ColumnsNode<T>[] {
  return rollUp<T, Columns>(
    rows,
    (row) => ({ columns: row.columns, total: row.total }),
    (a, b) => ({
      columns: a.columns.map((amount, index) => amount.plus(b.columns[index])),
      total: a.total.plus(b.total),
    }),
  );
}
