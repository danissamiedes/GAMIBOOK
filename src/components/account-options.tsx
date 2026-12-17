import type { AccountGroup } from "@/lib/ledger/coding-accounts";

/**
 * The options inside an account picker, grouped by where the account sits in
 * the chart. A browser renders a group label as a heading nobody can select,
 * which is exactly what is wanted: the whole chart is on offer and it is still
 * obvious that a purchase coded to Assets is not an expense.
 */
export function AccountOptions({ groups }: { groups: AccountGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.code} — {account.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}
