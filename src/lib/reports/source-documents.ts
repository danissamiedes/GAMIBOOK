import { prisma } from "@/lib/db";

/**
 * Getting from a posted line back to the document that caused it (SPEC §12).
 *
 * Every figure in a report drills to the lines behind it, and every line has
 * to drill one step further — to the bill, the invoice, the payment somebody
 * can look at and correct. Two things are needed for that: where the document
 * lives, and what it is called. The second matters as much as the first,
 * because "expense" on twelve rows tells a bookkeeper nothing, while the
 * supplier's reference tells them which piece of paper to find.
 *
 * The references are read in one query per kind rather than one per line: a
 * capped drill-down is a thousand lines, and a thousand round trips is a page
 * that never loads.
 */

export type SourceDocument = {
  /** The document's own number — the supplier's reference, the invoice
   * number — where it has one. */
  reference: string | null;
  /** The page that document lives on, when it has one of its own. */
  href: string | null;
};

/** Where a posted line's document lives. */
export function sourceDocumentHref(sourceType: string, sourceId: string | null): string | null {
  if (!sourceId) return null;
  switch (sourceType) {
    case "INVOICE":
      return `/invoices/${sourceId}`;
    case "WORK_ORDER":
      return `/work-orders/${sourceId}`;
    case "EXPENSE":
      return `/expenses/${sourceId}`;
    case "VENDOR_CREDIT":
      return `/vendor-credits/${sourceId}`;
    case "INVOICE_PAYMENT":
      return `/payments/${sourceId}`;
    case "CONSULTANT_PAYMENT":
      // Named for the consultant case but used for every bill payment, a
      // regular vendor's included: it is one register (SPEC §8.1/§8.2).
      return `/bill-payments/${sourceId}`;
    default:
      // A manual entry, a reclassification, an opening balance and a bank
      // transaction have no document apart from the entry itself, which the
      // line already links to.
      return null;
  }
}

export function sourceLabel(sourceType: string): string {
  return sourceType.toLowerCase().replace(/_/g, " ");
}

/** The key a line is looked up by. */
function keyOf(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

/**
 * The reference and link for each line's source document, keyed
 * `SOURCE_TYPE:id`. Lines with no document, or whose document has no number,
 * are simply absent — the caller falls back to the entry.
 */
export async function sourceDocuments(
  companyId: string,
  lines: { sourceType: string; sourceId: string | null }[],
): Promise<Map<string, SourceDocument>> {
  const byType = new Map<string, Set<string>>();
  for (const line of lines) {
    if (!line.sourceId) continue;
    const ids = byType.get(line.sourceType) ?? new Set<string>();
    ids.add(line.sourceId);
    byType.set(line.sourceType, ids);
  }

  const found = new Map<string, SourceDocument>();
  const take = (sourceType: string) => [...(byType.get(sourceType) ?? [])];
  const add = (
    sourceType: string,
    rows: { id: string; reference: string | null }[],
  ) => {
    for (const row of rows) {
      found.set(keyOf(sourceType, row.id), {
        reference: row.reference,
        href: sourceDocumentHref(sourceType, row.id),
      });
    }
  };

  // Each kind in one query, and only the kinds actually on the page. The
  // company is in every filter: a report must never reach another book's
  // document, whatever id a URL carries.
  const [expenses, invoices, workOrders, credits, payments, billPayments, bank] =
    await Promise.all([
      prisma.expense.findMany({
        where: { companyId, id: { in: take("EXPENSE") } },
        select: { id: true, reference: true },
      }),
      prisma.invoice.findMany({
        where: { companyId, id: { in: take("INVOICE") } },
        select: { id: true, invoiceNumber: true },
      }),
      prisma.workOrder.findMany({
        where: { companyId, id: { in: take("WORK_ORDER") } },
        select: { id: true, workOrderNumber: true },
      }),
      prisma.vendorCredit.findMany({
        where: { companyId, id: { in: take("VENDOR_CREDIT") } },
        select: { id: true, reference: true },
      }),
      prisma.payment.findMany({
        where: { companyId, id: { in: take("INVOICE_PAYMENT") } },
        select: { id: true, reference: true },
      }),
      prisma.billPayment.findMany({
        where: { companyId, id: { in: take("CONSULTANT_PAYMENT") } },
        select: { id: true, reference: true },
      }),
      prisma.bankTransaction.findMany({
        where: { companyId, id: { in: take("BANK_TRANSACTION") } },
        select: { id: true, reference: true },
      }),
    ]);

  add("EXPENSE", expenses);
  add("INVOICE", invoices.map((row) => ({ id: row.id, reference: row.invoiceNumber })));
  add("WORK_ORDER", workOrders.map((row) => ({ id: row.id, reference: row.workOrderNumber })));
  add("VENDOR_CREDIT", credits);
  add("INVOICE_PAYMENT", payments);
  add("CONSULTANT_PAYMENT", billPayments);
  // A bank transaction has no page of its own; its reference is still worth
  // printing, since that is what the statement calls it.
  add("BANK_TRANSACTION", bank);

  return found;
}

/** What to print and where to send a line, document or no document. */
export function documentFor(
  documents: Map<string, SourceDocument>,
  sourceType: string,
  sourceId: string | null,
): SourceDocument {
  if (!sourceId) return { reference: null, href: null };
  return (
    documents.get(keyOf(sourceType, sourceId)) ?? {
      reference: null,
      href: sourceDocumentHref(sourceType, sourceId),
    }
  );
}
