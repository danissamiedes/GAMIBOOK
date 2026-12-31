"use client";

import { SearchSelect } from "@/components/search-select";
import { oneGroup } from "@/components/picker-options";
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
    <SearchSelect
      name={name}
      ariaLabel={ariaLabel}
      groups={oneGroup(classes.map((item) => ({ value: item.id, label: classLabel(item) })))}
      value={value}
      onChange={onChange}
      emptyLabel="None"
      placeholder="Type to find a class"
    />
  );
}
