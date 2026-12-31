"use client";

import { useMemo, useState } from "react";
import { SearchSelect } from "@/components/search-select";
import { accountGroups } from "@/components/picker-options";
import { ClassSelect } from "@/components/class-select";
import { Button, Input } from "@/components/ui";
import { LINE_GRID_HINT, useLineGrid } from "@/components/line-grid";
import { RowGrip } from "@/components/row-grip";
import type { AccountGroup } from "@/lib/ledger/coding-accounts";
import type { ClassOption } from "@/lib/classes/classes";

export type CodingLine = {
  description: string;
  accountId: string;
  amount: string;
  /** Optional, and absent on a book with no classes (SPEC §12.1 extension). */
  classId?: string;
};

/**
 * What a document is split across: a line per account (SPEC §8.2, §8.3).
 *
 * A supplier's invoice is rarely one account — rent with the association dues
 * on it, materials with the delivery charge — and neither is a day's takings.
 * One line per account, and the total is added up rather than typed, because
 * a total somebody types beside lines that disagree with it is a document
 * that will be paid for the wrong amount.
 *
 * No quantity and no rate. These documents state amounts; the unit counts
 * behind them belong on an order, which already has them.
 */
export function CodingLineEditor({
  accounts,
  classes = [],
  currency,
  defaultAccountId,
  initialLines,
  descriptionRequired = false,
  descriptionPlaceholder,
  compact = false,
}: {
  /** The whole chart, grouped (SPEC §8.2). */
  accounts: AccountGroup[];
  /**
   * This book's classes. Empty — which is every book until someone opens one —
   * and the column is not rendered at all: no header, no field, nothing to
   * tab past. The feature costs nothing to a book that does not use it.
   */
  classes?: ClassOption[];
  /** What the document is in. Fixed for the whole form, so the total says it. */
  currency: string;
  defaultAccountId?: string;
  /** The lines the document already has, when correcting one. */
  initialLines?: CodingLine[];
  /** True where the line's description is the document, as on a receipt. */
  descriptionRequired?: boolean;
  descriptionPlaceholder?: string;
  /**
   * For a host narrower than a page of its own — the receipt queue, where the
   * editor sits beside a preview inside the layout's maximum width.
   *
   * It lowers the width below which the table starts scrolling sideways, not
   * the proportions: the columns are percentages, and at 600px they are still
   * a readable description, a picker, a class and a dozen characters of money.
   * The comfortable floor is a comfort, and a comfort that pushes the Amount
   * column off the card has stopped being one.
   */
  compact?: boolean;
}) {
  const classed = classes.length > 0;
  const blank = (): CodingLine => ({
    description: "",
    accountId: defaultAccountId ?? "",
    amount: "",
    classId: "",
  });

  // Seeded once: re-seeding on every render would overwrite a half-typed row.
  const [lines, setLines] = useState<CodingLine[]>(
    initialLines && initialLines.length > 0 ? initialLines : [blank()],
  );
  const { gridProps, addRow, removeRow, dragHandleProps, draggingIndex } = useLineGrid({
    setLines,
    blank,
    minLines: 1,
  });

  const update = (index: number, patch: Partial<CodingLine>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  const parse = (value: string) => {
    const parsed = Number.parseFloat(value.replace(/,/g, "").trim());
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const amounts = useMemo(() => lines.map((line) => parse(line.amount)), [lines]);
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  const fmt = (value: number) =>
    value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto" {...gridProps}>
        {/* Fixed layout, and the description is the widest of the three: it
            is the column somebody types a sentence into, while the account is
            a picker and the amount is a dozen characters at most. */}
        <table
          className={`w-full table-fixed text-sm ${
            compact
              ? classed
                ? "min-w-[600px]"
                : "min-w-[460px]"
              : classed
                ? "min-w-[820px]"
                : "min-w-[640px]"
          }`}
        >
          <colgroup>
            <col className={classed ? "w-[32%]" : "w-[44%]"} />
            <col className={classed ? "w-[26%]" : "w-[30%]"} />
            {classed ? <col className="w-[18%]" /> : null}
            <col className={classed ? "w-[16%]" : "w-[18%]"} />
            <col className={classed ? "w-[8%]" : "w-[8%]"} />
          </colgroup>
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="pb-2">Description</th>
              <th className="pb-2">Account</th>
              {classed ? <th className="pb-2">Class</th> : null}
              <th className="pb-2 pr-2 text-right">Amount</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr
                key={index}
                className={
                  draggingIndex === index ? "bg-brand-50 shadow-sm dark:bg-slate-800/70" : undefined
                }
              >
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-description`}
                    placeholder={descriptionPlaceholder ?? (descriptionRequired ? "" : "Optional")}
                    value={line.description}
                    onChange={(event) => update(index, { description: event.target.value })}
                    required={descriptionRequired}
                  />
                </td>
                <td className="py-1 pr-2">
                  <SearchSelect
                    name={`line-${index}-accountId`}
                    ariaLabel={`Account for line ${index + 1}`}
                    groups={accountGroups(accounts)}
                    value={line.accountId}
                    onChange={(accountId) => update(index, { accountId })}
                    emptyLabel="Select…"
                    placeholder="Type to find an account"
                    required
                  />
                </td>
                {classed ? (
                  <td className="py-1 pr-2">
                    <ClassSelect
                      name={`line-${index}-classId`}
                      ariaLabel={`Class for line ${index + 1}`}
                      value={line.classId ?? ""}
                      classes={classes}
                      onChange={(value) => update(index, { classId: value })}
                    />
                  </td>
                ) : null}
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-amount`}
                    inputMode="decimal"
                    className="text-right"
                    value={line.amount}
                    onChange={(event) => update(index, { amount: event.target.value })}
                    required
                  />
                </td>
                <td className="py-1 text-right whitespace-nowrap">
                  <RowGrip
                    index={index}
                    count={lines.length}
                    dragging={draggingIndex === index}
                    handleProps={dragHandleProps(index)}
                  />
                  {lines.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remove line ${index + 1}`}
                      onClick={() => removeRow(index)}
                    >
                      ×
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-200 dark:border-slate-800">
              <td className="pt-2" colSpan={classed ? 3 : 2}>
                <Button type="button" variant="secondary" onClick={addRow}>
                  Add line
                </Button>
              </td>
              <td className="pt-2 pr-2 text-right font-semibold tabular-nums">
                {currency} {fmt(total)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-slate-500">{LINE_GRID_HINT}</p>
    </div>
  );
}
