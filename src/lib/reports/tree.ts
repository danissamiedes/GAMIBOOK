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

/**
 * The rows a report shows, with any parent its children still need.
 *
 * Reports drop accounts with nothing in the period, which is right: a chart of
 * three hundred accounts should not print three hundred lines to show the
 * dozen that moved. But a parent with no postings *of its own* is exactly the
 * account that gets dropped while its children stay — and `treeOrder` then has
 * nowhere to file them, so they flatten to the top level and the subtotal that
 * was the point of grouping them disappears. A chart whose parents are
 * headings, which is most charts imported from elsewhere, loses every subtotal
 * it has.
 *
 * So a parent is kept whenever a child of it survived the filter. Its own line
 * reads zero, which is true, and the roll-up under its children is the figure
 * somebody was looking for.
 *
 * Order is taken from `all`, which the reports have already sorted by code, so
 * a re-added parent lands where it belongs rather than at the end.
 */
export function withParentsOfVisible<T extends { accountId: string; parentId: string | null }>(
  all: T[],
  visible: T[],
): T[] {
  const shown = new Set(visible.map((row) => row.accountId));
  const wanted = new Set(
    visible.map((row) => row.parentId).filter((id): id is string => Boolean(id)),
  );
  // Nothing to add: the common case, and it keeps the array identical.
  if ([...wanted].every((id) => shown.has(id))) return visible;

  return all.filter((row) => shown.has(row.accountId) || wanted.has(row.accountId));
}

/** `Total 6000 Payroll` — the label every renderer puts on a roll-up line. */
export function totalLabel(row: { code: string; name: string }): string {
  return `Total ${row.code} ${row.name}`;
}

export type Columns = { columns: Money[]; total: Money };

export type ColumnsNode<T> = TreeNode<T> & { total: Columns | null };

/**
 * Any report that puts a figure in several columns and totals it: the P&L by
 * month, by day, and by class.
 *
 * The columns are added element-wise and the period total with them, rather
 * than re-summed from the columns, so a roll-up line adds up across as well as
 * down — the same invariant the reports themselves keep.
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
