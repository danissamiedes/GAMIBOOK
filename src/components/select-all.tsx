"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The box at the top of a column of boxes (SPEC §3).
 *
 * A send screen lists everything waiting to go out, and the usual answer is
 * "all of them" — which was fifty clicks, and fifty chances to miss one and
 * not notice. One click now, and the same click again puts them back.
 *
 * It is not a form field: it carries no `name`, so nothing extra is posted. It
 * drives the boxes that are already there, and only those — a row with no
 * checkbox (a consultant marked not to be emailed) has nothing to tick and
 * stays untouched, which is the point of it having no box.
 *
 * Three states rather than two. All ticked, none ticked, and *some* — the
 * indeterminate dash, which is the honest answer after somebody unticks one
 * row. Without it the header box would show "all" over a list that is not all.
 *
 * It syncs by listening to the form rather than by owning the rows' state:
 * these lists are server-rendered, their boxes carry `defaultChecked` from the
 * URL, and making them controlled would mean lifting every row into client
 * state to add one convenience.
 */
export function SelectAll({
  field,
  label = "Select all",
}: {
  /** The `name` the row checkboxes share, e.g. "workOrderId". */
  field: string;
  label?: string;
}) {
  const box = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"none" | "some" | "all">("none");

  useEffect(() => {
    const form = box.current?.form;
    if (!form) return;

    const rows = () =>
      Array.from(form.querySelectorAll<HTMLInputElement>(`input[type=checkbox][name="${field}"]`));

    const sync = () => {
      const all = rows();
      const ticked = all.filter((row) => row.checked).length;
      setState(ticked === 0 ? "none" : ticked === all.length ? "all" : "some");
    };

    sync();
    form.addEventListener("change", sync);
    return () => form.removeEventListener("change", sync);
  }, [field]);

  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "some";
  }, [state]);

  return (
    <input
      ref={box}
      type="checkbox"
      className="size-4"
      aria-label={label}
      title={label}
      checked={state === "all"}
      onChange={(event) => {
        const next = event.target.checked;
        const form = box.current?.form;
        form
          ?.querySelectorAll<HTMLInputElement>(`input[type=checkbox][name="${field}"]`)
          .forEach((row) => {
            row.checked = next;
          });
        setState(next ? "all" : "none");
      }}
    />
  );
}
