import { prisma } from "@/lib/db";
import { today } from "@/lib/dates";
import type { ExpenseFormValues } from "./expense-form";

/**
 * The document behind `?copy=<id>`, as values to start a new one from.
 *
 * Copying is a drafting convenience and nothing else: it fills the form in
 * and stops. Nothing is posted, nothing links the two in the ledger, and
 * every field is still to be agreed — which is the point, since the reason to
 * copy last month's bill is usually that one number has moved.
 *
 * It opens dated today rather than on the original's date. A bill that
 * repeats belongs in the period you are in now, and a date silently inherited
 * from three months ago is the kind of mistake only found when the period
 * will not close. The due date goes with it, for the same reason: it is
 * worked out from the date and the terms, not copied from a bill that was
 * already due.
 *
 * The receipt is not copied either. One scan belongs to one document, and the
 * same image filed against two expenses is how a payment gets made twice.
 */
export async function expenseToCopy(
  where: { companyId: string },
  id: string,
  kind: "REGULAR" | "CONSULTANT",
): Promise<{ prefill: Partial<ExpenseFormValues>; from: string } | null> {
  const source = await prisma.expense.findFirst({
    where: { id, companyId: where.companyId, vendor: { kind } },
    include: { vendor: { select: { name: true } }, lines: { orderBy: { lineNumber: "asc" } } },
  });
  if (!source) return null;

  return {
    from: source.reference ? `${source.reference} · ${source.description}` : source.description,
    prefill: {
      kind: source.kind,
      date: today(),
      vendorId: source.vendorId,
      description: source.description,
      // The reference comes with it: a repeated document is almost always
      // numbered a step on from the last one, and retyping the whole string
      // to change one character of it is the kind of work this is here to
      // save. It is still required, still on the screen, and still the first
      // thing the note above the form asks to be checked.
      reference: source.reference,
      currency: source.currency,
      fxRate: source.fxRate.toString(),
      paymentAccountId: source.paymentAccountId,
      lines: source.lines.map((line) => ({
        description: line.description ?? "",
        accountId: line.accountId,
        amount: line.amount.toFixed(2),
        classId: line.classId ?? "",
      })),
    },
  };
}
