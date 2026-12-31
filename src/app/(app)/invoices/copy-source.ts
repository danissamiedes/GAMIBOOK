import { prisma } from "@/lib/db";

/**
 * The invoice or receipt behind `?copy=<id>`, as values to start a new one
 * from (SPEC §8.1).
 *
 * The same bargain as copying a bill: it fills the form in and stops. Nothing
 * is issued, nothing is posted, and the two documents are unrelated in the
 * ledger — a copy is a document in its own right, with its own number when it
 * comes to be issued.
 *
 * It opens dated today, and the due date is left to be worked out again from
 * the customer's terms. A monthly invoice copied from last month's is the
 * ordinary reason to do this, and it belongs in this period, due on this
 * period's reckoning.
 */
export async function invoiceToCopy(companyId: string, id: string) {
  const source = await prisma.invoice.findFirst({
    where: { id, companyId },
    include: {
      customer: { select: { name: true } },
      lines: { orderBy: { lineNumber: "asc" } },
    },
  });
  if (!source) return null;

  return {
    from: source.invoiceNumber
      ? `${source.invoiceNumber} · ${source.customer.name}`
      : source.customer.name,
    customerId: source.customerId,
    currency: source.currency,
    fxRate: source.fxRate.toString(),
    memo: source.memo ?? "",
    /** For an invoice: the lines as they were, item and rate included. */
    documentLines: source.lines.map((line) => ({
      itemId: line.itemId ?? "",
      description: line.description,
      quantity: line.quantity.toString(),
      rate: line.rate.toString(),
      accountId: line.incomeAccountId,
      classId: line.classId ?? "",
    })),
    /** For a receipt, where a line is a sum rather than a quantity and a rate. */
    codingLines: source.lines.map((line) => ({
      description: line.description,
      accountId: line.incomeAccountId,
      amount: line.quantity.mul(line.rate).toFixed(2),
      classId: line.classId ?? "",
    })),
  };
}
