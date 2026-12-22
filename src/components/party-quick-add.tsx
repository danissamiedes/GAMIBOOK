"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import {
  quickAddParty,
  type PartyKind,
  type QuickAddResult,
} from "@/app/(app)/expenses/party-actions";

export type PartyOption = {
  id: string;
  name: string;
  /** Absent where the screen does not show it — the sales receipt form. */
  defaultCurrency?: string;
};

/**
 * A party picker with "+ New" beside it (SPEC §8.2).
 *
 * The vendor on an expense, the consultant on their bill, the customer on an
 * invoice or a sales receipt: one component, because the thing that makes it
 * worth having is the same in all three.
 *
 * A native `<dialog>` rather than a hand-built overlay: the browser already
 * gives focus trapping, Escape to close, an inert background and the top
 * layer, and a bespoke modal gets every one of those subtly wrong.
 *
 * What makes this worth a client component at all is that it must *not*
 * navigate. The person is halfway through recording an expense; the date, the
 * reference and the coding are typed and unsaved. So the action returns the
 * new vendor rather than redirecting, and the only thing that changes on the
 * page is this list and what is selected in it.
 *
 * With JavaScript off the select still works — it is a plain `<select>` with
 * the vendors already in it — and the button is replaced by a link to the
 * Vendors screen, where the full form lives.
 */
export function PartyQuickAdd({
  name,
  kind,
  options,
  defaultValue,
  required,
  defaultCurrency,
  currencies,
  noneLabel,
  withCurrency = false,
  newHref,
}: {
  /** The form field this writes, e.g. "vendorId". */
  name: string;
  kind: PartyKind;
  options: PartyOption[];
  defaultValue?: string;
  required?: boolean;
  /** The company's own currency, which is what most vendors bill in. */
  defaultCurrency: string;
  currencies: readonly { code: string; label: string }[];
  /**
   * What the empty row says while nothing is chosen. Null leaves it out, for
   * the documents that always open with a party already selected.
   */
  noneLabel: string | null;
  /** "Acme (USD)", which the sales screens show so the currency is not a surprise. */
  withCurrency?: boolean;
  /** The full form, for the fields this pop-out leaves out. */
  newHref: string;
}) {
  const what =
    kind === "CONSULTANT" ? "consultant" : kind === "CUSTOMER" ? "customer" : "vendor";
  const show = (party: PartyOption) =>
    withCurrency && party.defaultCurrency
      ? `${party.name} (${party.defaultCurrency})`
      : party.name;
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const currencyField = useRef<HTMLSelectElement>(null);
  const [list, setList] = useState(options);
  const [selected, setSelected] = useState(defaultValue ?? "");
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /**
   * The value of the "+ New" row. It is never submitted: choosing it opens
   * the pop-out and puts the selection straight back where it was, so the
   * only values this field ever carries are a real id or nothing.
   */
  const NEW = "__new__";

  const openDialog = () => {
    setError(null);
    dialog.current?.showModal();
  };

  const close = () => {
    setError(null);
    dialog.current?.close();
  };

  const submit = () => {
    const typed = (nameField.current?.value ?? "").trim();
    const currency = currencyField.current?.value ?? defaultCurrency;
    if (!typed) {
      setError(`Give the ${what} a name.`);
      return;
    }

    startTransition(async () => {
      let result: QuickAddResult;
      try {
        result = await quickAddParty({ kind, name: typed, defaultCurrency: currency });
      } catch {
        // A failed action leaves the dialog open with what was typed still in
        // it: closing it would throw the name away and say nothing.
        setError("That did not save. Try again.");
        return;
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }

      setList((current) =>
        current.some((party) => party.id === result.id)
          ? current
          : [...current, { id: result.id, name: result.name, defaultCurrency: result.defaultCurrency }].sort(
              (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
            ),
      );
      setSelected(result.id);
      setNote(
        result.existed
          ? `${result.name} was already on the list, so that one is selected.`
          : `${result.name} added and selected.`,
      );
      if (nameField.current) nameField.current.value = "";
      close();
    });
  };

  return (
    <>
      <select
        name={name}
        value={selected}
        required={required}
        onChange={(event) => {
          const picked = event.target.value;
          setNote(null);
          if (picked === NEW) {
            // Not a value, an action. Leave the field on whatever it held.
            openDialog();
            return;
          }
          setSelected(picked);
        }}
        className="h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-950"
      >
        {noneLabel === null ? null : <option value="">{noneLabel}</option>}
        {/* First, where it is seen without hunting for it, and above the
            names so it does not move as the list grows. */}
        <option value={NEW}>+ New {what}…</option>
        {list.map((party) => (
          <option key={party.id} value={party.id}>
            {show(party)}
          </option>
        ))}
      </select>
      <noscript>
        <Link className="text-xs underline" href={newHref}>
          Add a {what}
        </Link>
      </noscript>

      {note ? <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">{note}</p> : null}

      <dialog
        ref={dialog}
        // `m-auto` restores the centring a modal <dialog> does for itself:
        // Tailwind's preflight sets `dialog { margin: 0 }`, which lands it in
        // the top-left corner of the viewport.
        className="m-auto w-[min(28rem,92vw)] rounded-lg border border-slate-200 bg-white p-0 text-slate-900 backdrop:bg-slate-900/40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      >
        {/* No <form> and no `name` on these fields, deliberately. A modal
            <dialog> is painted in the top layer but still sits inside the
            expense form in the DOM, so a named input here would be posted
            with the expense — and a form inside a form is not a thing HTML
            has. The two values are read off refs instead. */}
        <div className="space-y-4 p-5">
          <div>
            <h2 className="text-base font-semibold">
              New {what}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Added to the list and selected here. Nothing you have typed is
              lost, and nothing is posted.
            </p>
          </div>

          <label className="block text-sm">
            <span className="mb-1 block font-medium">Name</span>
            <input
              ref={nameField}
              maxLength={200}
              autoFocus
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-950"
              onKeyDown={(event) => {
                // Enter in a lone text field means "save this", not "submit
                // the expense behind it".
                if (event.key !== "Enter") return;
                event.preventDefault();
                submit();
              }}
            />
          </label>

          <label className="block text-sm">
            <span className="mb-1 block font-medium">Bills in</span>
            <select
              ref={currencyField}
              defaultValue={defaultCurrency}
              className="h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-950"
            >
              {currencies.map((currency) => (
                <option key={currency.code} value={currency.code}>
                  {currency.code} — {currency.label}
                </option>
              ))}
            </select>
          </label>

          {error ? (
            <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={pending}
              onClick={() => submit()}
              className="inline-flex h-9 items-center rounded-md bg-brand-600 px-3 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {pending ? "Saving…" : `Add ${what}`}
            </button>
            <button
              type="button"
              onClick={close}
              className="inline-flex h-9 items-center rounded-md border border-slate-300 px-3 text-sm font-medium hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <Link className="text-sm underline" href={newHref}>
              More fields
            </Link>
          </div>
        </div>
      </dialog>
    </>
  );
}
