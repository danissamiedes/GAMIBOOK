import { prisma } from "@/lib/db";
import { money, type Money } from "@/lib/money";
import { toBase } from "@/lib/ledger/fx";
import { openInvoicesAsOf, openPayablesAsOf } from "@/lib/reports/as-of";

/**
 * Unpaid bills and open invoices, document by document (SPEC §18).
 *
 * The aging reports answer "how old is what we are owed"; this answers the
 * question underneath it — *which* documents are still open, and what is left
 * on each. It is the list somebody works from when paying suppliers or
 * chasing customers, so it is grouped by the party, counted, subtotalled, and
 * ordered oldest first within each group.
 *
 * Both sides are the same report with the sign reversed, and both read the
 * same "open as at a date" queries the aging reports use. One definition of
 * what was outstanding on a date, used everywhere, is the only way the two
 * reports can be trusted to agree.
 */

export type UnpaidDocument = {
  id: string;
  /** The words a person reads: "Bill", "Invoice", "Credit note". */
  type: string;
  /** Its own number, where it has one. */
  number: string | null;
  /** What it was for, which is all some documents are known by. */
  label: string;
  date: Date;
  dueDate: Date;
  /** Days past due as at the report date; zero or less is not yet due. */
  pastDue: number;
  currency: string;
  /** The document's own total, in its own currency. */
  amount: Money;
  /** What is left on it, in its own currency. */
  openBalance: Money;
  /** The same, converted, so the subtotals add up in one currency. */
  baseAmount: Money;
  baseOpenBalance: Money;
  href: string;
};

export type UnpaidGroup = {
  partyId: string;
  partyName: string;
  documents: UnpaidDocument[];
  amount: Money;
  openBalance: Money;
};

export type UnpaidReport = {
  groups: UnpaidGroup[];
  amount: Money;
  openBalance: Money;
  /** True when every document on it is in the book's own currency, in which
   * case the amount columns need no explaining. */
  singleCurrency: boolean;
};

const PAYABLE_TYPES: Record<string, string> = {
  bill: "Bill",
  workOrder: "Work order",
  credit: "Credit note",
};

const PAYABLE_PATHS: Record<string, string> = {
  bill: "/expenses",
  workOrder: "/work-orders",
  credit: "/vendor-credits",
};

/** Every bill, work order and credit note still open on the date. */
export async function unpaidBills(options: {
  companyId: string;
  asOf: Date;
  baseCurrency: string;
  /** One vendor, when the report is narrowed to them. */
  vendorId?: string | null;
}): Promise<UnpaidReport> {
  const open = await openPayablesAsOf(options.companyId, options.asOf, null);
  return group(
    open
      .filter((row) => !options.vendorId || row.partyId === options.vendorId)
      .map((row) => ({
        row,
        type: PAYABLE_TYPES[row.type] ?? row.type,
        href: `${PAYABLE_PATHS[row.type] ?? "/expenses"}/${row.id}`,
      })),
    options.asOf,
    options.baseCurrency,
  );
}

/** Every invoice a customer has not finished paying. */
export async function openInvoices(options: {
  companyId: string;
  asOf: Date;
  baseCurrency: string;
  customerId?: string | null;
}): Promise<UnpaidReport> {
  const open = await openInvoicesAsOf(options.companyId, options.asOf);
  return group(
    open
      .filter((row) => !options.customerId || row.partyId === options.customerId)
      .map((row) => ({ row, type: "Invoice", href: `/invoices/${row.id}` })),
    options.asOf,
    options.baseCurrency,
  );
}

type Incoming = {
  row: {
    id: string;
    partyId: string;
    partyName: string;
    label: string;
    number: string | null;
    date: Date;
    dueDate: Date;
    currency: string;
    fxRate: { toString(): string };
    amount: { toString(): string };
    balanceDue: { toString(): string };
  };
  type: string;
  href: string;
};

function group(incoming: Incoming[], asOf: Date, baseCurrency: string): UnpaidReport {
  const byParty = new Map<string, UnpaidGroup>();
  let singleCurrency = true;

  for (const { row, type, href } of incoming) {
    const amount = money(row.amount.toString());
    const openBalance = money(row.balanceDue.toString());
    if (row.currency.toUpperCase() !== baseCurrency.toUpperCase()) singleCurrency = false;

    const document: UnpaidDocument = {
      id: row.id,
      type,
      number: row.number,
      label: row.label,
      date: row.date,
      dueDate: row.dueDate,
      // Whole days, counted from the date the report is run for: a document
      // due today is not overdue, and one due yesterday is a day late.
      pastDue: Math.floor((asOf.getTime() - row.dueDate.getTime()) / 86_400_000),
      currency: row.currency,
      amount,
      openBalance,
      baseAmount: toBase(amount, row.fxRate.toString()),
      baseOpenBalance: toBase(openBalance, row.fxRate.toString()),
      href,
    };

    const existing = byParty.get(row.partyId);
    if (existing) {
      existing.documents.push(document);
      existing.amount = existing.amount.plus(document.baseAmount);
      existing.openBalance = existing.openBalance.plus(document.baseOpenBalance);
      continue;
    }
    byParty.set(row.partyId, {
      partyId: row.partyId,
      partyName: row.partyName,
      documents: [document],
      amount: document.baseAmount,
      openBalance: document.baseOpenBalance,
    });
  }

  const groups = [...byParty.values()].sort((a, b) =>
    a.partyName.localeCompare(b.partyName, undefined, { sensitivity: "base" }),
  );
  // Oldest first inside a group: the one to deal with is at the top.
  for (const entry of groups) {
    entry.documents.sort((a, b) => a.date.getTime() - b.date.getTime());
  }

  let amount = money(0);
  let openBalance = money(0);
  for (const entry of groups) {
    amount = amount.plus(entry.amount);
    openBalance = openBalance.plus(entry.openBalance);
  }

  return { groups, amount, openBalance, singleCurrency };
}

/** The parties on a report, for the picker that narrows it to one of them. */
export async function partiesWithOpenDocuments(
  companyId: string,
  side: "payables" | "receivables",
): Promise<{ id: string; name: string }[]> {
  if (side === "receivables") {
    return prisma.customer.findMany({
      where: { companyId, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
  }
  return prisma.vendor.findMany({
    where: { companyId, isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
}
