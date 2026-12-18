import type { AccountType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { SYSTEM_ACCOUNTS } from "@/lib/ledger/accounts";
import { withParentNames } from "@/lib/ledger/account-tree";

/**
 * The accounts an expense, a bill or a vendor credit can be coded to.
 *
 * Not only the expense accounts. Half of what a business pays for is not an
 * expense at all: equipment and deposits are assets, a loan repayment settles
 * a liability, an owner taking money out is equity. Offering nothing but the
 * 5000s and 6000s forced those into the profit and loss, which is the wrong
 * statement — so the whole chart is offered and the person doing the books
 * decides, which is their job and not the form's.
 *
 * Two accounts are held back, and only two. A/R and A/P are control accounts
 * whose balances are the aging reports (SPEC §4.2): every movement in them has
 * to come from the document that caused it, or the ledger and the documents
 * stop agreeing and nobody can tell which is right. Paying a bill is a bill
 * payment, not an expense coded to A/P.
 *
 * Grouped, with the expense accounts first, because that is still what most
 * of these are and the alternative — one list in code order — buries them
 * under the balance sheet and makes the first option the bank account.
 */

export type AccountChoice = { id: string; code: string; name: string };
export type AccountGroup = { label: string; accounts: AccountChoice[] };

const LABELS: Record<AccountType, string> = {
  EXPENSE: "Expenses",
  ASSET: "Assets",
  LIABILITY: "Liabilities",
  EQUITY: "Equity",
  INCOME: "Income",
};

/**
 * Which group leads.
 *
 * Whatever the document is, most of its lines are coded to one kind of
 * account: a bill's to expenses, a receipt's to income. That kind goes first,
 * so the picker opens on the accounts the typist actually wants and the
 * option a blank line lands on is not the bank.
 */
const ORDERS: Record<"PURCHASE" | "SALE", AccountType[]> = {
  PURCHASE: ["EXPENSE", "ASSET", "LIABILITY", "EQUITY", "INCOME"],
  SALE: ["INCOME", "ASSET", "LIABILITY", "EQUITY", "EXPENSE"],
};

const CONTROL_ACCOUNTS: string[] = [
  SYSTEM_ACCOUNTS.ACCOUNTS_RECEIVABLE,
  SYSTEM_ACCOUNTS.ACCOUNTS_PAYABLE,
];

/**
 * Whether a document may be coded to this account at all.
 *
 * The one rule behind every picker in the app, exported so the spreadsheet
 * import can apply it too: a sheet and a form must agree about what a line is
 * allowed to say, or a receipt refuses on upload what it would have accepted
 * typed in.
 */
export function isCodeable(account: { systemKey?: string | null }): boolean {
  return !account.systemKey || !CONTROL_ACCOUNTS.includes(account.systemKey);
}

export async function codingAccounts(
  companyId: string,
  /** What is being coded. A sale leads with income, a purchase with expenses. */
  kind: "PURCHASE" | "SALE" = "PURCHASE",
): Promise<AccountGroup[]> {
  const rows = await prisma.account.findMany({
    where: { companyId, isActive: true },
    orderBy: { code: "asc" },
    select: { parentId: true, id: true, code: true, name: true, type: true, systemKey: true },
  });
  // Filtered here rather than in the query: `notIn` on a nullable column
  // drops every row whose systemKey is null, which is almost all of them.
  const named = await withParentNames(
    companyId,
    rows.filter(isCodeable),
  );

  return groupAccounts(named, kind);
}

/**
 * The same grouping for a list somebody else has already narrowed.
 *
 * A purchase order covers expenses and assets and nothing else, deliberately
 * — ordering fuel is one, ordering a laptop is the other, and ordering a
 * dividend is not a thing. Those screens still want the headings, so they
 * group what they have rather than taking the whole chart.
 */
export function groupAccounts(
  accounts: (AccountChoice & { type: AccountType })[],
  kind: "PURCHASE" | "SALE" = "PURCHASE",
): AccountGroup[] {
  return ORDERS[kind]
    .map((type) => ({
      label: LABELS[type],
      accounts: accounts
        .filter((account) => account.type === type)
        .map(({ id, code, name }) => ({ id, code, name })),
    }))
    .filter((group) => group.accounts.length > 0);
}

/** The option a form lands on when nothing else chooses: the leading group's first. */
export function firstCodingAccount(groups: AccountGroup[]): string | undefined {
  return groups[0]?.accounts[0]?.id;
}

/** Flat, for the places that only need to know whether an id is offered. */
export function codingAccountIds(groups: AccountGroup[]): string[] {
  return groups.flatMap((group) => group.accounts.map((account) => account.id));
}
