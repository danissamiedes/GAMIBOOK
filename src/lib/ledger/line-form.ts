import { parseMoney } from "@/lib/money";

/**
 * The lines a coding editor submits (SPEC §8.2, §8.3).
 *
 * `CodingLineEditor` names its fields `line-<n>-description`, `-accountId`
 * and `-amount`, and every form that uses it reads them the same way — a bill,
 * a direct expense, a sales receipt. Read once here so the three cannot drift
 * into disagreeing about what a blank row means.
 */
export type AccountLineInput = {
  accountId: string;
  amount: string | number;
  description?: string | null;
  /**
   * The class the row was coded to, or null. A book with no classes never
   * renders the field, so this is null on every row of every such form; the
   * posting checks the id belongs to the company before it is written.
   */
  classId?: string | null;
};

export function accountLinesFromForm(formData: FormData): AccountLineInput[] {
  const lines: AccountLineInput[] = [];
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
    // same number; an unreadable one becomes zero and is refused further in,
    // with the line number on it, rather than throwing on a Decimal.
    const parsed = parseMoney(value);
    lines.push({
      accountId: account,
      amount: parsed ? parsed.toFixed(2) : 0,
      description: String(formData.get(`line-${index}-description`) ?? "").trim() || null,
      classId: String(formData.get(`line-${index}-classId`) ?? "").trim() || null,
    });
  }
  return lines;
}
