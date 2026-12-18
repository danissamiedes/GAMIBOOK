import { prisma } from "@/lib/db";
import { accountingDate } from "@/lib/ledger/post";
import { money } from "@/lib/money";
import {
  PARTY_TRANSACTION_LIMIT,
  type PartyTotals,
  type PartyTransaction,
} from "./transactions";

/**
 * Everything this customer has been invoiced and has paid (SPEC §6).
 *
 * The mirror of `partyTransactions`, which answers the same question about a
 * vendor. It is a separate function rather than a flag on that one because
 * the documents are different tables with different rules — an invoice is
 * only in accounts receivable once it is issued, where a bill is in accounts
 * payable the moment it is recorded — and a single function pretending
 * otherwise would be a long list of branches with two meanings each.
 *
 * Documents, not postings, for the same reason: somebody opening AA PARILLA
 * wants to see the invoices, not a column of debits and credits.
 */

/**
 * How many documents the transactions tab would show.
 *
 * Counts, not fetches: the details tab needs the number on the tab and
 * nothing else, and reading every invoice to put a digit in a label is work
 * done for nobody.
 */
export async function customerTransactionCount(
  companyId: string,
  customerId: string,
): Promise<number> {
  const where = { companyId, customerId };
  const [invoices, orders, payments] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.salesOrder.count({ where }),
    prisma.payment.count({ where }),
  ]);
  return invoices + orders + payments;
}

export async function customerTransactions(options: {
  companyId: string;
  customerId: string;
  /** Inclusive, both ends. Omitted means everything on file. */
  from?: Date | null;
  to?: Date | null;
}): Promise<{ rows: PartyTransaction[]; totals: PartyTotals; truncated: boolean }> {
  // A period bounds the documents and therefore the totals with them: the
  // three figures at the top of the tab must be the three figures the rows
  // below add up to, or one of them is a lie.
  const period =
    options.from || options.to
      ? {
          ...(options.from ? { gte: accountingDate(options.from) } : {}),
          ...(options.to ? { lte: accountingDate(options.to) } : {}),
        }
      : undefined;
  const where = { companyId: options.companyId, customerId: options.customerId };

  const [invoices, orders, payments] = await Promise.all([
    prisma.invoice.findMany({
      where: { ...where, ...(period ? { issueDate: period } : {}) },
      orderBy: { issueDate: "desc" },
      take: PARTY_TRANSACTION_LIMIT,
      select: {
        id: true,
        issueDate: true,
        invoiceNumber: true,
        memo: true,
        currency: true,
        total: true,
        baseTotal: true,
        baseRelieved: true,
        status: true,
        voidedAt: true,
      },
    }),
    prisma.salesOrder.findMany({
      where: { ...where, ...(period ? { orderDate: period } : {}) },
      orderBy: { orderDate: "desc" },
      take: PARTY_TRANSACTION_LIMIT,
      select: {
        id: true,
        orderDate: true,
        orderNumber: true,
        memo: true,
        currency: true,
        total: true,
        fxRate: true,
        status: true,
      },
    }),
    prisma.payment.findMany({
      where: { ...where, ...(period ? { date: period } : {}) },
      orderBy: { date: "desc" },
      take: PARTY_TRANSACTION_LIMIT,
      select: {
        id: true,
        date: true,
        amount: true,
        currency: true,
        fxRate: true,
        reference: true,
        method: true,
        notes: true,
        reversedAt: true,
        applications: { select: { amountApplied: true } },
      },
    }),
  ]);

  const rows: PartyTransaction[] = [];
  let spend = money(0);
  let paid = money(0);
  let outstanding = money(0);

  for (const invoice of invoices) {
    const base = money(invoice.baseTotal);
    const open = base.minus(money(invoice.baseRelieved));
    /**
     * A draft is not a receivable. It has no number, it has not been sent,
     * and nothing of it has been posted — counting it would show the
     * customer owing money nobody has asked them for. It is still listed,
     * because it is part of the account's story.
     */
    const counted = !invoice.voidedAt && invoice.status !== "VOID" && invoice.status !== "DRAFT";

    if (counted) {
      spend = spend.plus(base);
      outstanding = outstanding.plus(open);
    }

    rows.push({
      id: invoice.id,
      date: invoice.issueDate,
      kind: "INVOICE",
      label: "Invoice",
      reference: invoice.invoiceNumber,
      description: invoice.memo ?? "",
      currency: invoice.currency,
      amount: money(invoice.total),
      baseAmount: base,
      outstanding: counted ? open : null,
      status: statusLabel(invoice.status, invoice.voidedAt),
      // The document's own page, not the list it happens to be on.
      href: `/invoices/${invoice.id}`,
    });
  }

  for (const order of orders) {
    /**
     * Never counted, whatever its state. A sales order posts nothing — it
     * becomes an invoice, and that invoice is what lands in receivables.
     * Counting both would show this customer owing twice what they do.
     */
    const base = money(order.total).times(money(order.fxRate));

    rows.push({
      id: order.id,
      date: order.orderDate,
      kind: "SALES_ORDER",
      label: "Sales order",
      reference: order.orderNumber,
      description: order.memo ?? "",
      currency: order.currency,
      amount: money(order.total),
      baseAmount: base,
      outstanding: null,
      status: statusLabel(order.status, null),
      href: `/sales-orders/${order.id}`,
    });
  }

  for (const payment of payments) {
    const base = money(payment.amount).times(money(payment.fxRate));
    if (!payment.reversedAt) paid = paid.plus(base);

    rows.push({
      id: payment.id,
      date: payment.date,
      kind: "PAYMENT",
      label: "Payment",
      reference: payment.reference,
      description:
        payment.notes ??
        `${payment.method.toLowerCase().replace(/_/g, " ")} · ${payment.applications.length} invoice${
          payment.applications.length === 1 ? "" : "s"
        }`,
      currency: payment.currency,
      // Positive, like every other row: the sign is put on at the point of
      // display.
      amount: money(payment.amount),
      baseAmount: base,
      outstanding: null,
      status: payment.reversedAt ? "Reversed" : "Received",
      href: `/payments/${payment.id}/edit`,
    });
  }

  // One list in date order, because that is how somebody reads an account:
  // the invoice, then what came in against it.
  rows.sort((a, b) => b.date.getTime() - a.date.getTime() || a.label.localeCompare(b.label));

  const truncated = rows.length > PARTY_TRANSACTION_LIMIT;
  return {
    rows: truncated ? rows.slice(0, PARTY_TRANSACTION_LIMIT) : rows,
    totals: { spend, paid, outstanding },
    truncated,
  };
}

function statusLabel(status: string, voidedAt: Date | null): string {
  if (voidedAt) return "Void";
  return status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " ");
}
