import type { PaymentMethod, Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PostingError } from "@/lib/errors";
import {
  computeLine,
  deleteDraftInvoice,
  issueInvoice,
  recalculateTotals,
  updateInvoice,
} from "@/lib/invoices/service";
import { recordPayment, reversePayment } from "@/lib/invoices/payments";
import { money, sum, toCents, type Money } from "@/lib/money";

/**
 * One sale paid on the spot (SPEC §8.3).
 *
 * A sales receipt is posted as an invoice and the payment that settles it,
 * both dated the same day, rather than a bare journal entry crediting income
 * and debiting cash. The entry would be a correct posting and the wrong
 * record: the sale would have no document number, would not appear in Sales by
 * customer (which reads invoices, not the ledger), and could not be shown to
 * the customer who paid.
 *
 * This is the posting the spreadsheet import performs row by row, lifted out
 * so the manual form can do exactly the same thing. A receipt typed in by hand
 * and one imported from a sheet must leave identical records behind, which
 * they cannot if each screen writes its own version of the three steps.
 */

/**
 * A receipt that failed partway. It carries the invoice left behind so the
 * caller can say what state the books are in: a draft that never got a number
 * posted nothing and has already been removed, but one that was issued is a
 * posted document sitting unpaid, and somebody has to know about it.
 */
export class SalesReceiptError extends PostingError {
  readonly strandedInvoiceId: string | null;

  constructor(message: string, strandedInvoiceId: string | null) {
    super(message);
    this.name = "SalesReceiptError";
    this.strandedInvoiceId = strandedInvoiceId;
  }
}

/** One thing on the receipt: what it was, what it cost, where it is credited. */
export type SalesReceiptLine = {
  description: string;
  amount: Prisma.Decimal.Value;
  /** Usually income; a deposit taken is a liability (SPEC §8.3). */
  incomeAccountId: string;
  /** Optional class (SPEC §12.1 extension). Null means unclassified. */
  classId?: string | null;
};

export type SalesReceiptInput = {
  companyId: string;
  customerId: string;
  /** The day of the sale. The invoice is dated and due this day, and so is the payment. */
  date: Date;
  /** The whole receipt, when it is one line. Ignored when `lines` are given. */
  amount?: Prisma.Decimal.Value;
  currency: string;
  /** The line, when there is one. Ignored when `lines` are given. */
  description?: string;
  incomeAccountId?: string;
  /** What was sold, a line each. A receipt for one thing has one. */
  lines?: SalesReceiptLine[];
  depositAccountId: string;
  method?: PaymentMethod;
  /** The receipt number, if the seller has one. Carried onto both documents. */
  reference?: string | null;
  notes?: string | null;
  userId?: string | null;
  role?: Role | null;
};

/** A receipt's lines, checked and numbered, with what they come to. */
type CheckedReceipt = {
  lines: {
    lineNumber: number;
    description: string;
    amount: Money;
    accountId: string;
    classId: string | null;
  }[];
  total: Money;
  reference: string | null;
};

/**
 * Everything that must be true before anything is written.
 *
 * Shared by recording a receipt and correcting one, because the two must
 * agree about what a receipt is allowed to be. A correction that accepted a
 * line the original would have refused is how a screen quietly becomes two
 * different rules.
 */
async function checkReceipt(input: {
  companyId: string;
  customerId: string;
  currency: string;
  amount?: Prisma.Decimal.Value;
  description?: string;
  incomeAccountId?: string;
  lines?: SalesReceiptLine[];
  reference?: string | null;
}): Promise<CheckedReceipt> {
  const reference = input.reference?.trim() || null;

  // The lines are the receipt and the total is their sum. A caller with one
  // thing to record still passes a description, an amount and an account —
  // an import row, mostly — and gets a receipt with one line.
  const given: SalesReceiptLine[] =
    input.lines && input.lines.length > 0
      ? input.lines
      : [
          {
            description: input.description ?? "",
            amount: input.amount ?? 0,
            incomeAccountId: input.incomeAccountId ?? "",
          },
        ];

  const lines = given.map((line, index) => {
    const amount = toCents(money(line.amount));
    if (amount.lessThanOrEqualTo(0)) {
      throw new SalesReceiptError(
        given.length === 1
          ? "A receipt must be more than zero"
          : `Line ${index + 1} must be more than zero`,
        null,
      );
    }
    const description = line.description?.trim();
    if (!description) {
      throw new SalesReceiptError(
        given.length === 1 ? "Say what was sold" : `Line ${index + 1} needs a description`,
        null,
      );
    }
    if (!line.incomeAccountId) {
      throw new SalesReceiptError(`Line ${index + 1} needs an account`, null);
    }
    return {
      lineNumber: index + 1,
      description,
      amount,
      accountId: line.incomeAccountId,
      classId: line.classId ?? null,
    };
  });
  const total: Money = sum(lines.map((line) => line.amount));

  // What the invoice row carries of its own, rather than through the ledger:
  // the customer and the currency. The accounts are checked where they are
  // used — `postJournalEntry` refuses one that is not this company's or is
  // inactive — but these two are written straight onto the document, so
  // nothing else would ever catch them.
  const customer = await prisma.customer.findFirst({
    where: { id: input.customerId, companyId: input.companyId },
    select: { id: true },
  });
  if (!customer) throw new SalesReceiptError("Customer not found in this company", null);

  // The accounts, before anything is written. They would be caught further in
  // — the posting refuses an account that is not this company's — but only
  // after an invoice exists, and a half-made receipt is a worse answer than a
  // refusal.
  const wanted = [...new Set(lines.map((line) => line.accountId))];
  const found = await prisma.account.count({
    where: { id: { in: wanted }, companyId: input.companyId, isActive: true },
  });
  if (found !== wanted.length) {
    throw new SalesReceiptError("That account is not in this company’s chart", null);
  }

  const company = await prisma.company.findUniqueOrThrow({
    where: { id: input.companyId },
    select: { baseCurrency: true },
  });
  // A receipt posts at a rate of 1, so it is the base currency or it is not a
  // receipt: a sale in another currency goes through an invoice and a payment,
  // where the rate on the day can be stated.
  if (input.currency.toUpperCase() !== company.baseCurrency.toUpperCase()) {
    throw new SalesReceiptError(
      `A sales receipt is recorded in ${company.baseCurrency}. For a sale in ` +
        `${input.currency.toUpperCase()}, raise an invoice and record the payment against it.`,
      null,
    );
  }

  return { lines, total, reference };
}

export async function recordSalesReceipt(
  input: SalesReceiptInput,
): Promise<{ invoiceId: string; paymentId: string }> {
  const { lines, total, reference } = await checkReceipt(input);

  let invoiceId: string | null = null;
  let issued = false;

  try {
    // Dated and due the same day, so it is never receivable and never appears
    // in an aging report. The memo carries the receipt number because a draft
    // has no number of its own yet.
    const invoice = await prisma.invoice.create({
      data: {
        companyId: input.companyId,
        customerId: input.customerId,
        issueDate: input.date,
        dueDate: input.date,
        currency: input.currency.toUpperCase(),
        fxRate: 1,
        memo: reference ? `Receipt ${reference}` : "Sales receipt",
        terms: "Paid on receipt",
        // What makes it findable as a receipt rather than as an invoice that
        // happens to have been paid quickly.
        isSalesReceipt: true,
        lines: {
          create: lines.map((line) => ({
            lineNumber: line.lineNumber,
            description: line.description,
            quantity: 1,
            rate: line.amount,
            amount: computeLine({ quantity: 1, rate: line.amount }),
            incomeAccountId: line.accountId,
            classId: line.classId,
          })),
        },
      },
      select: { id: true },
    });
    invoiceId = invoice.id;
    await prisma.$transaction((tx) => recalculateTotals(invoice.id, tx));

    await issueInvoice({
      companyId: input.companyId,
      invoiceId: invoice.id,
      userId: input.userId,
      role: input.role,
    });
    issued = true;

    const { payment } = await recordPayment({
      companyId: input.companyId,
      customerId: input.customerId,
      date: input.date,
      amount: total,
      currency: input.currency,
      depositAccountId: input.depositAccountId,
      method: input.method ?? "CASH",
      reference,
      notes: input.notes ?? null,
      applications: [{ invoiceId: invoice.id, amountApplied: total }],
      userId: input.userId,
      role: input.role,
    });

    return { invoiceId: invoice.id, paymentId: payment.id };
  } catch (caught) {
    let message = caught instanceof Error ? caught.message : String(caught);

    // A draft that never got a number posted nothing and is nobody's record,
    // so it goes rather than sitting in the invoice list looking like
    // unfinished work. One that was issued stays: it is a posted document, and
    // whoever tried to record the receipt is told it is sitting unpaid.
    if (invoiceId && !issued) {
      try {
        await deleteDraftInvoice(input.companyId, invoiceId);
        invoiceId = null;
      } catch {
        message = `${message} (a draft invoice was left behind — delete it before trying again)`;
      }
    } else if (invoiceId && issued) {
      message = `${message} — the sale was recorded but not the payment, so it is sitting unpaid`;
    }

    throw new SalesReceiptError(message, invoiceId);
  }
}

/**
 * Correcting a receipt already recorded (SPEC §8.3, §7.1).
 *
 * A receipt is two postings — the sale and the cash that settled it — so a
 * correction has to undo both and write both again. The order is the only one
 * that works: the payment comes off first, because an invoice with cash
 * sitting on it cannot be amended at all, and letting the amount move under a
 * payment would leave the sale and the money disagreeing with nothing on
 * either screen saying so.
 *
 * Nothing is deleted. The original entries stay, each with its reversal, and
 * the invoice keeps its number — the same trail a corrected bill leaves, for
 * the same reason: the books have to show what was recorded as well as what
 * is now true.
 */
export async function updateSalesReceipt(input: {
  companyId: string;
  /** The invoice the receipt was posted as. */
  invoiceId: string;
  customerId: string;
  date: Date;
  currency: string;
  lines: SalesReceiptLine[];
  depositAccountId: string;
  method?: PaymentMethod;
  reference?: string | null;
  notes?: string | null;
  userId?: string | null;
  role?: Role | null;
}): Promise<{ invoiceId: string; paymentId: string }> {
  const existing = await prisma.invoice.findFirst({
    where: { id: input.invoiceId, companyId: input.companyId, isSalesReceipt: true },
    include: {
      applications: {
        select: { payment: { select: { id: true, date: true, reversedAt: true } } },
      },
    },
  });
  if (!existing) throw new SalesReceiptError("Sales receipt not found in this company", null);
  if (existing.status === "VOID") {
    throw new SalesReceiptError(
      "A void sales receipt cannot be corrected. Record a new one instead.",
      null,
    );
  }

  // Everything checked before anything is undone: a correction that fails
  // halfway would otherwise leave the sale posted and the cash reversed.
  const { lines, total, reference } = await checkReceipt(input);

  const live = existing.applications
    .map((application) => application.payment)
    .filter((payment) => !payment.reversedAt);

  for (const payment of live) {
    await reversePayment({
      companyId: input.companyId,
      paymentId: payment.id,
      // Back to the day it was written, the way an amended posting reverses:
      // the correction belongs on the day it is made, the undoing on the day
      // being undone.
      date: payment.date,
      userId: input.userId,
      role: input.role,
    });
  }

  let amended = false;
  try {
    await updateInvoice({
      companyId: input.companyId,
      invoiceId: existing.id,
      customerId: input.customerId,
      // Issued and due the same day, so a corrected receipt is no more
      // receivable than the original was.
      issueDate: input.date,
      dueDate: input.date,
      memo: reference ? `Receipt ${reference}` : "Sales receipt",
      lines: lines.map((line) => ({
        description: line.description,
        quantity: 1,
        rate: line.amount,
        incomeAccountId: line.accountId,
        classId: line.classId,
      })),
      userId: input.userId,
      role: input.role,
    });
    amended = true;

    const { payment } = await recordPayment({
      companyId: input.companyId,
      customerId: input.customerId,
      date: input.date,
      amount: total,
      currency: input.currency,
      depositAccountId: input.depositAccountId,
      method: input.method ?? "CASH",
      reference,
      notes: input.notes ?? null,
      applications: [{ invoiceId: existing.id, amountApplied: total }],
      userId: input.userId,
      role: input.role,
    });

    return { invoiceId: existing.id, paymentId: payment.id };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    // Whoever tried to correct it has to be told what state it is in. The
    // sale is a posted document either way; what differs is whether the cash
    // is back on it.
    throw new SalesReceiptError(
      amended
        ? `${message} — the sale was corrected but the payment was not re-recorded, so it is sitting unpaid`
        : `${message} — the payment was reversed but the sale was not corrected, so it is sitting unpaid`,
      existing.id,
    );
  }
}
