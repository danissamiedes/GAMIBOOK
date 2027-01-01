import type { AccountType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { money, type Money } from "@/lib/money";
import { normalBalance } from "@/lib/ledger/accounts";
import { documentFor, sourceDocuments } from "@/lib/reports/source-documents";

/**
 * The lines behind a total (SPEC §12).
 *
 * `accountDetail` answers "what is in this account"; a report's totals are not
 * one account. Total expenses, a sub-account roll-up, gross profit — each is a
 * figure made of several accounts, and clicking it has to show the postings
 * that make it, not a page that says to go and look at each account in turn.
 *
 * Three things it is careful about.
 *
 * **The subtotals come from the ledger, not from the lines on screen.** A long
 * period is capped so the page stays a page, and a capped list whose totals
 * were added up from what survived the cap would disagree with the report it
 * was opened from. The figures are grouped in SQL over every line in the
 * period; the cap only decides how many are printed.
 *
 * **Each account's figure is stated on its own normal side**, exactly as the
 * report states it, so the subtotals here and the lines there are the same
 * numbers.
 *
 * **The grand total is only given when it means something.** Add the figures
 * of a set of expense accounts and you have total expenses. Add income and
 * expense accounts the same way and you have nothing — income is credit-normal
 * and expenses are debit-normal, so the sum is income *plus* costs, which is
 * not a figure on any statement. For a mixed set the debit and credit columns
 * are totalled and no net is claimed.
 */

export const DETAIL_LINE_CAP = 1000;

export type DetailLine = {
  lineId: string;
  entryId: string;
  entryNumber: number;
  date: Date;
  memo: string | null;
  description: string | null;
  sourceType: string;
  sourceId: string | null;
  /** The source document's own number, where it has one. */
  reference: string | null;
  /** That document's page, so a line drills one step further (SPEC §12). */
  href: string | null;
  partyName: string | null;
  debit: Money;
  credit: Money;
};

export type DetailGroup = {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  rows: DetailLine[];
  debit: Money;
  credit: Money;
  /** Positive on the account's normal side — the figure the report prints. */
  amount: Money;
};

export type TransactionDetail = {
  groups: DetailGroup[];
  totalDebit: Money;
  totalCredit: Money;
  /** The sum of the accounts' own figures, or null when the set is mixed. */
  net: Money | null;
  /** Every line in the period, before the cap. */
  lineCount: number;
  /** True when more lines exist than are printed. */
  truncated: boolean;
};

export async function transactionDetail(options: {
  companyId: string;
  accountIds: string[];
  /** Inclusive. Omit for "since the beginning of the books", as a balance sheet is read. */
  from?: Date | null;
  /** Inclusive. */
  to: Date;
  /**
   * Narrow to one class, the way the P&L by class drills (SPEC §12.1
   * extension). `"none"` means the lines carrying no class — that report's
   * Unclassified column — and is deliberately not the same as omitting this,
   * which means every line whatever its class.
   */
  classId?: string | "none" | null;
  limit?: number;
}): Promise<TransactionDetail> {
  const limit = options.limit ?? DETAIL_LINE_CAP;

  const accounts = await prisma.account.findMany({
    where: { id: { in: options.accountIds }, companyId: options.companyId },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true, type: true },
  });
  if (accounts.length === 0) {
    return {
      groups: [],
      totalDebit: money(0),
      totalCredit: money(0),
      net: money(0),
      lineCount: 0,
      truncated: false,
    };
  }

  const ids = accounts.map((account) => account.id);
  const where = {
    accountId: { in: ids },
    ...(options.classId === "none"
      ? { classId: null }
      : options.classId
        ? { classId: options.classId }
        : {}),
    entry: {
      companyId: options.companyId,
      date: { lte: options.to, ...(options.from ? { gte: options.from } : {}) },
    },
  };

  const [grouped, lineCount, lines] = await Promise.all([
    prisma.journalLine.groupBy({
      by: ["accountId"],
      where,
      _sum: { debit: true, credit: true },
    }),
    prisma.journalLine.count({ where }),
    prisma.journalLine.findMany({
      where,
      include: {
        entry: {
          select: {
            id: true,
            entryNumber: true,
            date: true,
            memo: true,
            sourceType: true,
            sourceId: true,
          },
        },
        customer: { select: { name: true } },
        vendor: { select: { name: true } },
      },
      orderBy: [
        { entry: { date: "asc" } },
        { entry: { entryNumber: "asc" } },
        { lineNumber: "asc" },
      ],
      take: limit,
    }),
  ]);

  // One lookup for every line's document, rather than one per line.
  const documents = await sourceDocuments(
    options.companyId,
    lines.map((line) => ({ sourceType: line.entry.sourceType, sourceId: line.entry.sourceId })),
  );

  const sums = new Map(grouped.map((row) => [row.accountId, row._sum]));
  const byAccount = new Map<string, DetailLine[]>(ids.map((id) => [id, []]));
  for (const line of lines) {
    const document = documentFor(documents, line.entry.sourceType, line.entry.sourceId);
    byAccount.get(line.accountId)?.push({
      lineId: line.id,
      entryId: line.entry.id,
      entryNumber: line.entry.entryNumber,
      date: line.entry.date,
      memo: line.entry.memo,
      description: line.description,
      sourceType: line.entry.sourceType,
      sourceId: line.entry.sourceId,
      reference: document.reference,
      href: document.href,
      partyName: line.customer?.name ?? line.vendor?.name ?? null,
      debit: money(line.debit),
      credit: money(line.credit),
    });
  }

  const groups: DetailGroup[] = accounts.map((account) => {
    const sum = sums.get(account.id);
    const debit = money(sum?.debit ?? 0);
    const credit = money(sum?.credit ?? 0);
    const net = debit.minus(credit);
    return {
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      rows: byAccount.get(account.id) ?? [],
      debit,
      credit,
      amount: normalBalance(account.type) === "DEBIT" ? net : net.negated(),
    };
  });

  const uniform = new Set(accounts.map((account) => normalBalance(account.type))).size === 1;

  return {
    groups,
    totalDebit: groups.reduce<Money>((total, group) => total.plus(group.debit), money(0)),
    totalCredit: groups.reduce<Money>((total, group) => total.plus(group.credit), money(0)),
    net: uniform
      ? groups.reduce<Money>((total, group) => total.plus(group.amount), money(0))
      : null,
    lineCount,
    truncated: lineCount > lines.length,
  };
}

/** The ids a drill-down link carries, read back safely. */
export function parseAccountIds(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set(value.split(",").map((id) => id.trim()).filter(Boolean))].slice(0, 200);
}
