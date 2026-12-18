"use client";

import { Select } from "@/components/ui";
import { classLabel, type ClassOption } from "@/lib/classes/classes";

/**
 * The class picker on a document line (SPEC §12.1 extension).
 *
 * Always optional, and the blank option says so in words rather than leaving
 * an empty row at the top of the list: "None" is a choice somebody makes, not
 * a field they failed to fill in.
 */
export function ClassSelect({
  name,
  value,
  classes,
  onChange,
  ariaLabel,
}: {
  name: string;
  value: string;
  classes: ClassOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
}) {
  return (
    <Select
      name={name}
      value={value}
      aria-label={ariaLabel}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">None</option>
      {classes.map((item) => (
        <option key={item.id} value={item.id}>
          {classLabel(item)}
        </option>
      ))}
    </Select>
  );
}
