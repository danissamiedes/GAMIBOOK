import type { AccountSubtype, AccountType } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Sub-accounts (SPEC §4.1).
 *
 * An account may name another as its parent, and then it is reported
 * underneath it with a subtotal: `6000 Payroll` with `6010 Teachers` and
 * `6020 Admin` under it reads as three lines and a total rather than three
 * lines somebody has to add up.
 *
 * Four rules, and all of them exist to keep a subtotal meaning what it says.
 *
 * **One level.** SPEC §4.1 says one is enough and it is right: a parent must
 * have no parent of its own, and an account that already has children cannot
 * be given one. Two levels doubles the rules — which subtotal does a
 * grandchild belong to — for a shape almost nobody keeps by hand.
 *
 * **A child is filed with its parent.** It takes the parent's type and
 * subtype, because the subtotal has to sit inside one section of one report.
 * A Cost of Sales account nested under an Expense parent would appear in the
 * Expenses subtotal and the Cost of Sales total at once, and the two would
 * disagree. So choosing a parent sets those two fields rather than arguing
 * with them.
 *
 * **A parent keeps its own balance.** Anything already posted straight to it
 * stays posted straight to it, and it is still offered everywhere an account
 * is chosen. The reports print its own line and then a roll-up — its own
 * figure plus its children's — so neither number has to be guessed at. The
 * alternative, a parent that is only a heading, would mean an account with
 * postings could not be made a parent at all, which is exactly the account
 * somebody wants to split up.
 *
 * **Nothing in the ledger moves.** A parent is a reporting relationship. Every
 * posting still refers to one account by id, section totals are unchanged, and
 * the balance sheet balances exactly as it did — the rows are only regrouped.
 */

/** What a parent must be, for the rules above to hold. */
export type ParentCandidate = {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  parentId: string | null;
};

export type ParentProblem =
  | "parentNotFound"
  | "parentIsSelf"
  | "parentHasParent"
  | "parentOfParent";

export const PARENT_PROBLEM_MESSAGES: Record<ParentProblem, string> = {
  parentNotFound: "That parent account is no longer here.",
  parentIsSelf: "An account cannot be its own parent.",
  parentHasParent:
    "That account is already a sub-account of another, and sub-accounts go only one level deep.",
  parentOfParent:
    "This account has sub-accounts of its own, so it cannot become one. Move them first.",
};

export type ParentCheck =
  | { ok: true; parent: ParentCandidate | null }
  | { ok: false; problem: ParentProblem };

/**
 * Settle whether `parentId` may be this account's parent.
 *
 * `accountId` is null when the account does not exist yet, which is the add
 * form: there is no self-parenting to rule out and no children to strand.
 */
export async function checkParent(options: {
  companyId: string;
  accountId: string | null;
  parentId: string | null;
}): Promise<ParentCheck> {
  if (!options.parentId) return { ok: true, parent: null };
  if (options.accountId && options.parentId === options.accountId) {
    return { ok: false, problem: "parentIsSelf" };
  }

  const parent = await prisma.account.findFirst({
    where: { id: options.parentId, companyId: options.companyId },
    select: { id: true, code: true, name: true, type: true, subtype: true, parentId: true },
  });
  if (!parent) return { ok: false, problem: "parentNotFound" };
  // One level: the parent must be a top-level account itself.
  if (parent.parentId) return { ok: false, problem: "parentHasParent" };

  if (options.accountId) {
    const children = await prisma.account.count({
      where: { companyId: options.companyId, parentId: options.accountId },
    });
    if (children > 0) return { ok: false, problem: "parentOfParent" };
  }

  return { ok: true, parent };
}

/**
 * The accounts that may be offered as a parent for `accountId`.
 *
 * Deactivated accounts are left out, with one exception: the parent this
 * account already has. A select that silently omits the current value saves a
 * different one than it shows, and "the parent was archived" is no reason to
 * un-file an account nobody touched.
 */
export async function parentOptions(options: {
  companyId: string;
  /** Null on the add form. Excluded from its own list, with its children. */
  accountId?: string | null;
  /** The parent it has now, so an archived one still appears. */
  currentParentId?: string | null;
}): Promise<ParentCandidate[]> {
  const [all, childCount] = await Promise.all([
    prisma.account.findMany({
      where: {
        companyId: options.companyId,
        parentId: null,
        ...(options.currentParentId
          ? { OR: [{ isActive: true }, { id: options.currentParentId }] }
          : { isActive: true }),
      },
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true, type: true, subtype: true, parentId: true },
    }),
    options.accountId
      ? prisma.account.count({
          where: { companyId: options.companyId, parentId: options.accountId },
        })
      : Promise.resolve(0),
  ]);

  // An account that is already a parent cannot become a child, so it is
  // offered nothing to be a child of.
  if (childCount > 0) return [];
  return all.filter((account) => account.id !== options.accountId);
}

/** One row of a chart or a report, placed in the tree. */
export type TreeNode<T> = {
  row: T;
  /** 0 for a top-level account, 1 for a sub-account. */
  depth: 0 | 1;
  /** True when this parent has children in this same list. */
  hasChildren: boolean;
};

type Placeable = { accountId?: string; id?: string; code: string; parentId: string | null };

const idOf = (row: Placeable) => row.accountId ?? row.id ?? "";

/**
 * Put a flat list of accounts in tree order: each parent, then its children by
 * code.
 *
 * A child whose parent is not in this same list — filtered out as a zero row,
 * or sitting in another section of the report — is placed at the top level
 * rather than dropped. A report that quietly loses an account because of how
 * it was grouped is worse than one that fails to indent it.
 */
export function treeOrder<T extends Placeable>(rows: T[]): TreeNode<T>[] {
  const present = new Set(rows.map(idOf));
  const byCode = (a: T, b: T) => a.code.localeCompare(b.code, undefined, { numeric: true });

  const roots = rows.filter((row) => !row.parentId || !present.has(row.parentId)).sort(byCode);
  const childrenOf = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.parentId || !present.has(row.parentId)) continue;
    const list = childrenOf.get(row.parentId) ?? [];
    list.push(row);
    childrenOf.set(row.parentId, list);
  }
  for (const list of childrenOf.values()) list.sort(byCode);

  const out: TreeNode<T>[] = [];
  for (const root of roots) {
    const children = childrenOf.get(idOf(root)) ?? [];
    out.push({ row: root, depth: 0, hasChildren: children.length > 0 });
    for (const child of children) out.push({ row: child, depth: 1, hasChildren: false });
  }
  return out;
}

/**
 * Tree order, with a roll-up line added after each parent's children.
 *
 * The result is the list of lines a report prints, in order: the parent's own
 * figure, then its sub-accounts, then one more line repeating the parent with
 * `total` set to its own figure plus theirs. A roll-up printed before the
 * children it covers reads as a mistake, which is why it is placed here rather
 * than left to each renderer to get right four times over.
 *
 * `amountOf` is given rather than assumed because the reports carry different
 * shapes: one figure on the P&L, a debit and a credit on the trial balance, a
 * column per month on the monthly P&L.
 */
export function rollUp<T extends Placeable, A>(
  rows: T[],
  amountOf: (row: T) => A,
  add: (a: A, b: A) => A,
): (TreeNode<T> & { total: A | null })[] {
  const out: (TreeNode<T> & { total: A | null })[] = [];

  const closeWith = (node: TreeNode<T>) => {
    const id = idOf(node.row);
    const total = rows
      .filter((row) => row.parentId === id)
      .reduce((running, row) => add(running, amountOf(row)), amountOf(node.row));
    out.push({ ...node, total });
  };

  let open: TreeNode<T> | null = null;
  for (const node of treeOrder(rows)) {
    // A new top-level account closes the one before it, if it had children.
    if (node.depth === 0 && open) {
      closeWith(open);
      open = null;
    }
    out.push({ ...node, total: null });
    if (node.depth === 0 && node.hasChildren) open = node;
  }
  if (open) closeWith(open);

  return out;
}

/**
 * Rewrite each account's name as `Parent:Child`, for the dropdowns.
 *
 * The lists a person picks an account from are flat and often filtered, so
 * indentation has nothing to hang on; the parent's name in the label is what
 * tells somebody that `6010 Teachers` is payroll rather than an unrelated
 * account that happens to sort there.
 *
 * Costs nothing in a book that uses no sub-accounts: with no parent among the
 * rows, the list comes back untouched and no query is made.
 */
export async function withParentNames<T extends { name: string; parentId: string | null }>(
  companyId: string,
  accounts: T[],
): Promise<T[]> {
  const parentIds = [...new Set(accounts.map((a) => a.parentId).filter(Boolean))] as string[];
  if (parentIds.length === 0) return accounts;

  const parents = await prisma.account.findMany({
    where: { id: { in: parentIds }, companyId },
    select: { id: true, name: true },
  });
  const nameById = new Map(parents.map((parent) => [parent.id, parent.name]));

  return accounts.map((account) => {
    const parentName = account.parentId ? nameById.get(account.parentId) : null;
    return parentName ? { ...account, name: `${parentName}:${account.name}` } : account;
  });
}
