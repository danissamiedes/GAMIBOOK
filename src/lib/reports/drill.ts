import { isoDate } from "@/lib/dates";

/**
 * Where a figure on a report leads (SPEC §12).
 *
 * Every amount on a statement is a sum of journal lines, and clicking it has
 * to land on exactly those lines over exactly that period — the month in a
 * monthly column, the prior period in a comparison column, everything up to a
 * date on a balance sheet. The links are built here so the four statements
 * cannot drift apart in what a figure means.
 *
 * One account goes to the account detail screen, which can show a running
 * balance because there is only one balance to run. Several go to transaction
 * detail, which groups them and totals each.
 */

export type DrillRange = {
  /** Omitted for a balance-sheet figure: everything up to `to`. */
  from?: Date | null;
  to: Date;
};

function dates(range: DrillRange): string {
  return `to=${isoDate(range.to)}${range.from ? `&from=${isoDate(range.from)}` : ""}`;
}

/** One account's lines. */
export function accountDrill(accountId: string, range: DrillRange): string {
  return `/reports/account/${accountId}?${dates(range)}`;
}

/**
 * The lines behind a figure, however many accounts make it up.
 *
 * Null when nothing does: a figure with no accounts behind it — a balance
 * sheet's retained earnings, which is computed from prior years rather than
 * posted — is not a link, because there is nothing honest to show.
 */
export function drill(
  accountIds: string[],
  range: DrillRange,
  title: string,
): string | null {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return null;
  if (ids.length === 1) return accountDrill(ids[0], range);
  return `/reports/transactions?accounts=${ids.join(",")}&title=${encodeURIComponent(
    title,
  )}&${dates(range)}`;
}

/**
 * The lines behind one column of the P&L by class (SPEC §12.1 extension).
 *
 * Always the transaction-detail screen, even for a single account: the account
 * screen runs a balance down the page, and a balance run over one class of one
 * account is not a balance of anything.
 *
 * `classId` of null is the Unclassified column, which is a filter in its own
 * right — "the lines with no class" — and not the absence of one.
 */
export function classDrill(
  accountIds: string[],
  range: DrillRange,
  title: string,
  classId: string | null,
): string | null {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return null;
  return `/reports/transactions?accounts=${ids.join(",")}&class=${
    classId ?? "none"
  }&title=${encodeURIComponent(title)}&${dates(range)}`;
}
