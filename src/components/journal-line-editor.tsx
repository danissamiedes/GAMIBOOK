"use client";

import { useMemo, useState } from "react";
import { Button, Input } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { oneGroup } from "@/components/picker-options";
import { ClassSelect } from "@/components/class-select";
import { LINE_GRID_HINT, useLineGrid } from "@/components/line-grid";
import { RowGrip } from "@/components/row-grip";
import type { ClassOption } from "@/lib/classes/classes";

type AccountOption = { id: string; code: string; name: string };

type Line = {
  accountId: string;
  description: string;
  debit: string;
  credit: string;
  /** Optional, and absent on a book with no classes (SPEC §12.1 extension). */
  classId?: string;
};

/** What a copied entry hands this editor to start from. */
export type JournalEditorLine = Line;

const EMPTY: Line = { accountId: "", description: "", debit: "", credit: "", classId: "" };

/**
 * Manual journal entry lines. Keyboard-first, with a running total that shows
 * the difference before the server rejects it — the balance rule is enforced
 * on the server and in the database, but a bookkeeper should see the problem
 * while typing, not after submitting.
 */
export function JournalLineEditor({
  accounts,
  classes = [],
  initialLines,
}: {
  accounts: AccountOption[];
  /**
   * This book's classes. Empty and the column is not rendered.
   *
   * A manual entry is where an accrual, a depreciation charge or a correction
   * is written, and those are exactly the figures a class report would
   * otherwise be missing — so the column belongs here as much as on an
   * invoice, even though nothing in the ledger requires it.
   */
  classes?: ClassOption[];
  /**
   * Lines to open with — a copied entry's, say. They are a starting point and
   * nothing more: the editor owns them from the first keystroke, and nothing
   * is posted until the form is submitted.
   */
  initialLines?: JournalEditorLine[];
}) {
  const classed = classes.length > 0;
  const [lines, setLines] = useState<Line[]>(() => {
    const given = (initialLines ?? []).map((line) => ({ ...EMPTY, ...line }));
    // Two lines is the floor whatever was handed over, so a copy of something
    // odd still opens on a form that can balance.
    while (given.length < 2) given.push({ ...EMPTY });
    return given;
  });
  // Two lines is the floor: an entry with one line cannot balance (SPEC §4.2).
  const { gridProps, addRow, removeRow, dragHandleProps, draggingIndex } = useLineGrid({
    setLines,
    blank: () => ({ ...EMPTY }),
    minLines: 2,
  });

  const update = (index: number, patch: Partial<Line>) =>
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );

  const totals = useMemo(() => {
    const parse = (value: string) => {
      const cleaned = value.replace(/,/g, "").trim();
      const parsed = Number.parseFloat(cleaned);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const debit = lines.reduce((total, line) => total + parse(line.debit), 0);
    const credit = lines.reduce((total, line) => total + parse(line.credit), 0);
    return { debit, credit, difference: debit - credit };
  }, [lines]);

  const fmt = (value: number) =>
    value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto" {...gridProps}>
        <table className={`w-full text-sm ${classed ? "min-w-[820px]" : "min-w-[640px]"}`}>
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="pb-2">Account</th>
              <th className="pb-2">Description</th>
              {classed ? <th className="pb-2">Class</th> : null}
              <th className="pb-2 text-right">Debit</th>
              <th className="pb-2 text-right">Credit</th>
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
                <td className="py-1 pr-2">
                  <SearchSelect
                    name={`line-${index}-accountId`}
                    ariaLabel={`Account for line ${index + 1}`}
                    groups={oneGroup(
                      accounts.map((account) => ({
                        value: account.id,
                        label: `${account.code} — ${account.name}`,
                      })),
                    )}
                    value={line.accountId}
                    onChange={(accountId) => update(index, { accountId })}
                    emptyLabel="Select an account…"
                    placeholder="Type to find an account"
                  />
                </td>
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-description`}
                    value={line.description}
                    onChange={(event) =>
                      update(index, { description: event.target.value })
                    }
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
                    name={`line-${index}-debit`}
                    inputMode="decimal"
                    className="text-right"
                    value={line.debit}
                    onChange={(event) =>
                      update(index, { debit: event.target.value, credit: "" })
                    }
                  />
                </td>
                <td className="py-1 pr-2">
                  <Input
                    name={`line-${index}-credit`}
                    inputMode="decimal"
                    className="text-right"
                    value={line.credit}
                    onChange={(event) =>
                      update(index, { credit: event.target.value, debit: "" })
                    }
                  />
                </td>
                <td className="py-1 text-right whitespace-nowrap">
                  <RowGrip
                    index={index}
                    count={lines.length}
                    dragging={draggingIndex === index}
                    handleProps={dragHandleProps(index)}
                  />
                  {lines.length > 2 ? (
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
            <tr className="border-t border-slate-200 text-sm dark:border-slate-800">
              <td className="pt-2" colSpan={classed ? 3 : 2}>
                <Button type="button" variant="secondary" onClick={addRow}>
                  Add line
                </Button>
              </td>
              <td className="pt-2 text-right font-medium">
                {fmt(totals.debit)}
              </td>
              <td className="pt-2 text-right font-medium">
                {fmt(totals.credit)}
              </td>
              <td />
            </tr>
            <tr>
              <td
                colSpan={classed ? 3 : 2}
                className="pt-1 text-right text-xs text-slate-500"
              >
                Difference
              </td>
              <td
                colSpan={2}
                className={`pt-1 text-right text-sm font-semibold ${
                  Math.abs(totals.difference) < 0.005
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-red-600 dark:text-red-400"
                }`}
              >
                {fmt(totals.difference)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-slate-500">{LINE_GRID_HINT}</p>
      <input type="hidden" name="lineCount" value={lines.length} />
    </div>
  );
}
