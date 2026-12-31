/**
 * The shapes a searchable picker takes, and the two ways the app builds them.
 *
 * Plain module, not a component: a server-rendered screen needs to turn its
 * accounts into picker rows before it hands them over, and a function living
 * in a "use client" file cannot be called from the server at all.
 */
export type PickerOption = { value: string; label: string };
export type PickerGroup = { label: string | null; options: PickerOption[] };

/** The shape every account picker already had, as groups a picker can render. */
export function accountGroups(
  groups: { label: string; accounts: { id: string; code: string; name: string }[] }[],
): PickerGroup[] {
  return groups.map((group) => ({
    label: group.label,
    options: group.accounts.map((account) => ({
      value: account.id,
      label: `${account.code} — ${account.name}`,
    })),
  }));
}

/** One ungrouped list — vendors, customers, classes, items. */
export function oneGroup(options: PickerOption[]): PickerGroup[] {
  return [{ label: null, options }];
}

/**
 * Does a row answer what was typed?
 *
 * Every word has to appear somewhere in the row, so "loan" finds "2100 Loan
 * Payable" and "1210 Staff Loans" alike, "loan pay" finds the first of those
 * whichever order it is typed in, and "2100" finds it by number. Matching
 * anywhere rather than at the start is the whole point: a chart is read by
 * name far more often than by code, and nobody remembers which it was filed
 * under.
 */
export function matches(label: string, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = label.toLowerCase();
  return words.every((word) => text.includes(word));
}

/** The groups, with only the rows that answer the query, empty ones dropped. */
export function narrow(groups: PickerGroup[], query: string): PickerGroup[] {
  if (!query.trim()) return groups;
  return groups
    .map((group) => ({
      label: group.label,
      options: group.options.filter((option) => matches(option.label, query)),
    }))
    .filter((group) => group.options.length > 0);
}
