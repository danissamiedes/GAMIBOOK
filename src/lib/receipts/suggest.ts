import { prisma } from "@/lib/db";

/**
 * "This looks like one you have recorded before."
 *
 * The suggestion is deliberately the dullest rule that is actually right most
 * of the time: match the vendor name the reader found against the book's own
 * vendor list, then offer the account and the payment account that vendor's
 * last direct expense used. No model, no scoring, no learned weights — because
 * the row has to be able to say *why* it is suggesting something, and
 * "MERALCO was last coded to 6200 Utilities" is a sentence a bookkeeper can
 * agree or disagree with in a second. A confidence percentage is not.
 *
 * Nothing here decides anything. Every field it fills is a default on a form
 * somebody still has to look at and press Record on.
 */

export type ReceiptSuggestion = {
  /** The vendor the read name was matched to, if any. */
  vendorId: string | null;
  vendorName: string | null;
  /** How the name was matched — shown so a wrong match is obvious. */
  match: "exact" | "contains" | null;
  expenseAccountId: string | null;
  paymentAccountId: string | null;
  /** The account code and name, for the sentence on the row. */
  accountLabel: string | null;
  /** When that last expense was, so a stale suggestion reads as stale. */
  lastUsedOn: Date | null;
};

const EMPTY: ReceiptSuggestion = {
  vendorId: null,
  vendorName: null,
  match: null,
  expenseAccountId: null,
  paymentAccountId: null,
  accountLabel: null,
  lastUsedOn: null,
};

/** Fold case and squeeze whitespace, so "SM  Supermarket" matches "SM Supermarket". */
function normalise(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Work out a suggestion for each of a queue's receipts, in a fixed number of
 * queries however long the queue is.
 *
 * Keyed by receipt id. A receipt whose vendor could not be read, or whose
 * vendor has no direct expense yet, gets an empty suggestion rather than
 * being absent — the screen asks for every row and should not have to
 * remember which ones it may ask about.
 */
export async function suggestCoding(
  companyId: string,
  receipts: { id: string; readVendorName: string | null }[],
): Promise<Map<string, ReceiptSuggestion>> {
  const out = new Map<string, ReceiptSuggestion>();
  for (const receipt of receipts) out.set(receipt.id, EMPTY);

  const names = [
    ...new Set(
      receipts
        .map((receipt) => receipt.readVendorName)
        .filter((name): name is string => Boolean(name && name.trim()))
        .map(normalise),
    ),
  ];
  if (names.length === 0) return out;

  // Every active vendor, once. A book has tens or hundreds of vendors, not
  // thousands, and matching in memory is what lets a "contains" match work
  // both ways round without a query per receipt.
  const vendors = await prisma.vendor.findMany({
    where: { companyId, kind: "REGULAR", isActive: true },
    select: { id: true, name: true },
  });
  if (vendors.length === 0) return out;

  const byExact = new Map(vendors.map((vendor) => [normalise(vendor.name), vendor]));

  function matchVendor(readName: string) {
    const needle = normalise(readName);
    const exact = byExact.get(needle);
    if (exact) return { vendor: exact, match: "exact" as const };

    // A receipt prints "MERALCO ELECTRIC CO." where the books say "Meralco",
    // and a scanner prints the branch after the name. Either containing the
    // other is a match; the longest such vendor name wins, so "SM Supermarket"
    // beats "SM" on a receipt that says SM SUPERMARKET CEBU.
    const candidates = vendors
      .filter((vendor) => {
        const name = normalise(vendor.name);
        // Two letters is not a match, it is a coincidence.
        if (name.length < 3) return false;
        return needle.includes(name) || name.includes(needle);
      })
      .sort((a, b) => b.name.length - a.name.length);
    return candidates[0] ? { vendor: candidates[0], match: "contains" as const } : null;
  }

  const matched = new Map<string, { id: string; name: string; match: "exact" | "contains" }>();
  for (const name of names) {
    const found = matchVendor(name);
    if (found) matched.set(name, { ...found.vendor, match: found.match });
  }
  if (matched.size === 0) return out;

  // The last direct expense for each matched vendor. Grouped in one pass
  // rather than a query per vendor: a queue of fifty receipts from ten
  // vendors should not be ten round trips.
  const vendorIds = [...new Set([...matched.values()].map((vendor) => vendor.id))];
  const history = await prisma.expense.findMany({
    where: {
      companyId,
      vendorId: { in: vendorIds },
      kind: "DIRECT",
      voidedAt: null,
    },
    select: {
      vendorId: true,
      date: true,
      expenseAccountId: true,
      paymentAccountId: true,
    },
    // Newest first by the date it bears, then by when it was entered, so two
    // expenses on the same day resolve to the one recorded last.
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 500,
  });

  const lastByVendor = new Map<string, (typeof history)[number]>();
  for (const expense of history) {
    if (!expense.vendorId) continue;
    if (!lastByVendor.has(expense.vendorId)) lastByVendor.set(expense.vendorId, expense);
  }

  // The accounts those expenses used, so a retired one can be left out and an
  // active one can be named in full on the row. An Expense carries the ids
  // and not the relations, so this is a second query rather than an include.
  const accountIds = [
    ...new Set(
      [...lastByVendor.values()]
        .flatMap((expense) => [expense.expenseAccountId, expense.paymentAccountId])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const accounts = new Map(
    (
      await prisma.account.findMany({
        where: { companyId, id: { in: accountIds } },
        select: { id: true, code: true, name: true, isActive: true },
      })
    ).map((account) => [account.id, account]),
  );

  for (const receipt of receipts) {
    if (!receipt.readVendorName) continue;
    const vendor = matched.get(normalise(receipt.readVendorName));
    if (!vendor) continue;

    const last = lastByVendor.get(vendor.id);
    const expenseAccount = last ? accounts.get(last.expenseAccountId) : undefined;
    const paymentAccount = last?.paymentAccountId
      ? accounts.get(last.paymentAccountId)
      : undefined;
    // A vendor with no history still earns the match: filling the vendor in
    // saves the same look-up, and the account is simply left to be chosen.
    const usable = expenseAccount?.isActive ? last : null;

    out.set(receipt.id, {
      vendorId: vendor.id,
      vendorName: vendor.name,
      match: vendor.match,
      expenseAccountId: usable?.expenseAccountId ?? null,
      // An account that has since been retired is not offered — a suggestion
      // that cannot be saved is worse than none.
      paymentAccountId: usable && paymentAccount?.isActive ? usable.paymentAccountId : null,
      accountLabel:
        usable && expenseAccount ? `${expenseAccount.code} — ${expenseAccount.name}` : null,
      lastUsedOn: usable?.date ?? null,
    });
  }

  return out;
}
