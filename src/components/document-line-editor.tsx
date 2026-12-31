"use client";

import { useMemo, useState } from "react";
import { SearchSelect } from "@/components/search-select";
import { accountGroups, oneGroup } from "@/components/picker-options";
import { ClassSelect } from "@/components/class-select";
import { Button, Input } from "@/components/ui";
import { LINE_GRID_HINT, useLineGrid } from "@/components/line-grid";
import { RowGrip } from "@/components/row-grip";
import type { AccountGroup } from "@/lib/ledger/coding-accounts";
import type { ClassOption } from "@/lib/classes/classes";
type ItemOption = {
  id: string;
  name: string;
  defaultRate: string | null;
  accountId: string | null;
};

export type Line = {
  itemId: string;
  description: string;
  quantity: string;
  rate: string;
  accountId: string;
  /** Optional, and absent on a book with no classes (SPEC §12.1 extension). */
  classId?: string;
};

/**
 * Line editor for invoices and work orders (SPEC §8.1: description, quantity
 * and rate are the three fields that matter). Keyboard-first — Tab from the
 * last field adds a row — with a running total, because a bookkeeper should
 * see the document total while typing.
 */
export function DocumentLineEditor({
  accounts,
  classes = [],
  items = [],
  accountLabel = "Account",
  currency,
  defaultAccountId,
  initialLines,
}: {
  /** The accounts on offer, grouped by where they sit in the chart. */
  accounts: AccountGroup[];
  /**
   * This book's classes. Empty — every book until someone opens one — and the
   * column is not rendered: no header, no field, nothing to tab past.
   */
  classes?: ClassOption[];
  items?: ItemOption[];
  accountLabel?: string;
  currency: string;
  defaultAccountId?: string;
  /** Existing lines, when editing. Omitted on a new document. */
  initialLines?: Line[];
}) {
  const classed = classes.length > 0;
  const blank = (): Line => ({
    itemId: "",
    description: "",
    quantity: "1",
    rate: "",
    accountId: defaultAccountId ?? "",
    classId: "",
  });

  // Seeded once. The editor owns its rows from here, and re-seeding on every
  // render would overwrite what someone is in the middle of typing. When the
  // caller needs to start it over on a different document, it gives the
  // component a different `key`.
  const [lines, setLines] = useState<Line[]>(
    initialLines && initialLines.length > 0 ? initialLines : [blank()],
  );
  const { gridProps, addRow, removeRow, dragHandleProps, draggingIndex } = useLineGrid({
    setLines,
    blank,
    minLines: 1,
  });

  const update = (index: number, patch: Partial<Line>) =>
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );

  const applyItem = (index: number, itemId: string) => {
    const item = items.find((candidate) => candidate.id === itemId);
    update(index, {
      itemId,
      ...(item
        ? {
            description: item.name,
            rate: item.defaultRate ?? "",
            accountId: item.accountId ?? lines[index].accountId,
          }
        : {}),
    });
  };

  const parse = (value: string) => {
    const parsed = Number.parseFloat(value.replace(/,/g, "").trim());
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const amounts = useMemo(
    () => lines.map((line) => parse(line.quantity) * parse(line.rate)),
    [lines],
  );
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  const fmt = (value: number) =>
    value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto" {...gridProps}>
        <table className={`w-full text-sm ${classed ? "min-w-[900px]" : "min-w-[720px]"}`}>
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              {items.length > 0 ? <th className="pb-2">Item</th> : null}
              <th className="pb-2">Description</th>
              <th className="pb-2 w-24 text-right">Quantity</th>
              <th className="pb-2 w-32 text-right">Rate</th>
              <th className="pb-2 pr-2 w-36 text-right">Amount</th>
              <th className="pb-2">{accountLabel}</th>
              {classed ? <th className="pb-2">Class</th> : null}
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr
                key={index}
                className={
                  draggingIndex === index
                    ? "bg-brand-50 shadow-sm dark:bg-slate-800/70"
                    : undefined
                }
              >
                {items.length > 0 ? (
                  <td className="py-1 pr-2">
                    <SearchSelect
                      ariaLabel={`Item for line ${index + 1}`}
                      groups={oneGroup(items.map((item) => ({ value: item.id, label: item.name })))}
                      value={line.itemId}
                      onChange={(itemId) => applyItem(index, itemId)}
                      emptyLabel="—"
                      placeholder="Type to find an item"
                    />
                  </td>
                ) : null}
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-description`}
                    value={line.description}
                    onChange={(event) =>
                      update(index, { description: event.target.value })
                    }
                    required
                  />
                </td>
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-quantity`}
                    inputMode="decimal"
                    className="text-right"
                    value={line.quantity}
                    onChange={(event) =>
                      update(index, { quantity: event.target.value })
                    }
                  />
                </td>
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-rate`}
                    inputMode="decimal"
                    className="text-right"
                    value={line.rate}
                    onChange={(event) =>
                      update(index, { rate: event.target.value })
                    }
                  />
                </td>
                <td className="py-1 pr-2 text-right tabular-nums text-slate-600 dark:text-slate-300">
                  {fmt(amounts[index])}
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
              <td className="pt-2" colSpan={items.length > 0 ? 4 : 3}>
                <Button type="button" variant="secondary" onClick={addRow}>
                  Add line
                </Button>
              </td>
              <td className="pt-2 text-right font-semibold tabular-nums">
                {currency} {fmt(total)}
              </td>
              <td colSpan={classed ? 3 : 2} />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-slate-500">{LINE_GRID_HINT}</p>
      <input type="hidden" name="lineCount" value={lines.length} />
    </div>
  );
}
