import type { Prisma } from "@prisma/client";
import { PostingError } from "@/lib/errors";
import { money, parseMoney, toCents, type Money } from "@/lib/money";
import { toBase } from "@/lib/ledger/fx";

/**
 * The accounts a bill or expense is split across (SPEC §8.2).
 *
 * A supplier's invoice is rarely one account. Rent and the association dues on
 * the same statement, materials and the delivery charge, a repair with parts
 * on it — recording those as one line forces a choice between coding the whole
 * thing wrongly and typing the same invoice in twice under two reference
 * numbers, which is how a bill ends up paid twice.
 *
 * So the lines are the record and the header follows them: the expense's
 * amount is their sum, and its `expenseAccountId` is the first line's account,
 * kept because a hundred readers ask for "the account" of a single-line
 * expense and every one of them would otherwise have to grow a special case.
 * An expense recorded before lines existed has exactly one, written by the
 * migration, so nothing has to handle an expense without them.
 */
export type ExpenseLineInput = {
  accountId: string;
  amount: Prisma.Decimal.Value;
  description?: string | null;
};

export type ResolvedExpenseLine = {
  lineNumber: number;
  accountId: string;
  description: string | null;
  /** In the document's currency. */
  amount: Money;
  /** The same line in the base currency, which is what posts. */
  baseAmount: Money;
};

export type ResolvedExpenseLines = {
  lines: ResolvedExpenseLine[];
  /** The document total: the lines' sum, never typed in beside them. */
  amount: Money;
  /** What the credit side carries, so the entry balances to the cent. */
  baseAmount: Money;
  /** The header's account: the first line's. */
  expenseAccountId: string;
};

/**
 * Reads the lines a caller gave, or makes one out of the single account and
 * amount the older callers still pass.
 *
 * Both shapes are accepted on purpose. An import row, a recurring template, a
 * receipt from the inbox and a vendor credit each describe one cost on one
 * account, and asking them all to wrap it in an array would be ceremony that
 * buys nothing.
 */
export function readExpenseLines(input: {
  lines?: ExpenseLineInput[] | null;
  expenseAccountId?: string | null;
  amount?: Prisma.Decimal.Value | null;
  fxRate: Money;
}): ResolvedExpenseLines {
  const given: ExpenseLineInput[] =
    input.lines && input.lines.length > 0
      ? input.lines
      : input.expenseAccountId
        ? [{ accountId: input.expenseAccountId, amount: input.amount ?? 0 }]
        : [];

  if (given.length === 0) throw new PostingError("An expense needs at least one line");

  const lines = given.map((line, index) => {
    const amount = toCents(money(line.amount));
    if (amount.lessThanOrEqualTo(0)) {
      throw new PostingError(
        given.length === 1
          ? "An expense must be more than zero"
          : `Line ${index + 1} must be more than zero`,
      );
    }
    if (!line.accountId) throw new PostingError(`Line ${index + 1} needs an account`);
    return {
      lineNumber: index + 1,
      accountId: line.accountId,
      description: line.description?.trim() || null,
      amount,
      // Each line is converted on its own and the credit is their sum, rather
      // than the total being converted once and the lines rounded to fit it:
      // the second way leaves the entry out by a cent and the whole posting is
      // refused by the balance guard.
      baseAmount: toBase(amount, input.fxRate),
    };
  });

  return {
    lines,
    amount: lines.reduce<Money>((total, line) => total.plus(line.amount), money(0)),
    baseAmount: lines.reduce<Money>((total, line) => total.plus(line.baseAmount), money(0)),
    expenseAccountId: lines[0].accountId,
  };
}

/** Reads the `line-<n>-…` fields the expense form submits. */
export function expenseLinesFromForm(formData: FormData): ExpenseLineInput[] {
  const lines: ExpenseLineInput[] = [];
  for (let index = 0; ; index += 1) {
    const accountId = formData.get(`line-${index}-accountId`);
    const amount = formData.get(`line-${index}-amount`);
    if (accountId === null && amount === null) break;
    const account = String(accountId ?? "").trim();
    const value = String(amount ?? "").trim();
    // A row left blank is a row somebody added and changed their mind about,
    // not an error to stop them on.
    if (!account && !value) continue;
    // Typed by a person, so "1,200.00" and " 1200 " both have to read as the
    // same number; an unreadable one becomes zero and is refused below with
    // the line number on it rather than throwing on a Decimal it cannot parse.
    const parsed = parseMoney(value);
    lines.push({
      accountId: account,
      amount: parsed ?? 0,
      description: String(formData.get(`line-${index}-description`) ?? "").trim() || null,
    });
  }
  return lines;
}
