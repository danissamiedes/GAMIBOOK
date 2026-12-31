"use client";

import { createPortal } from "react-dom";
import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import { narrow, type PickerGroup, type PickerOption } from "@/components/picker-options";

export type { PickerGroup, PickerOption };

/**
 * A picker you can type into (SPEC §3).
 *
 * A chart of accounts runs to a hundred rows and a vendor list to several
 * hundred. A native dropdown only jumps to the first letter, so finding
 * "2100 Loan Payable" meant scrolling past everything between — and knowing
 * it was filed under Liabilities before you started. Typing "loan" now
 * narrows the list to what contains it, by code or by name, anywhere in
 * either.
 *
 * It is a real `<select>` underneath, and that is the point. The select holds
 * the value, so every form posts exactly what it always did, the server reads
 * one field, and a browser with no script — or one where this component fails
 * to hydrate — gets the dropdown it had before rather than a dead text box.
 * The search box only appears once the page is live in a browser.
 *
 * What it will not do is accept something that is not on the list. Typing is
 * for finding, not for adding: an account that does not exist cannot be
 * posted to, and a half-typed vendor name is how two spellings of one
 * supplier get into a book. Screens that can add on the spot pass `action`,
 * which puts "+ New…" in the list as a row that does something rather than a
 * value that gets saved.
 */
/**
 * Module-level and never re-created: React resubscribes whenever the
 * subscribe function's identity changes, and a fresh closure every render is
 * a resubscribe every render.
 */
/**
 * Where the list goes: under the field, or above it when the window has more
 * room that way. 288px is the list's own 16rem plus a little, so a picker
 * near the foot of a long form opens upwards instead of off the screen.
 */
function below(rect: DOMRect) {
  const room = window.innerHeight - rect.bottom;
  return room > 288 || room > rect.top
    ? { left: rect.left, width: rect.width, top: rect.bottom + 4 }
    : { left: rect.left, width: rect.width, bottom: window.innerHeight - rect.top + 4 };
}

const NEVER_CHANGES = () => () => {};
const IN_A_BROWSER = () => true;
const ON_THE_SERVER = () => false;

export function SearchSelect({
  name,
  groups,
  value: controlled,
  defaultValue = "",
  onChange,
  required = false,
  emptyLabel,
  action,
  ariaLabel,
  placeholder = "Type to search",
  className = "",
  disabled = false,
}: {
  name?: string;
  /** The options, in their groups. A group with a null label has no heading. */
  groups: PickerGroup[];
  /** Controlled hosts (the line editors) pass this; forms use defaultValue. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  required?: boolean;
  /** The blank row's words — "None", "All vendors", "Select…". Omitted, there is no blank row. */
  emptyLabel?: string;
  /** A row that acts instead of choosing: quick-add, typically. */
  action?: { label: string; onSelect: () => void };
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}) {
  const listId = useId();
  const [own, setOwn] = useState(defaultValue);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const picked = useRef<HTMLSelectElement>(null);
  const sheet = useRef<HTMLUListElement>(null);
  const [at, setAt] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(
    null,
  );

  /**
   * The list is drawn against the window rather than inside the field, and
   * measured each time it opens. A picker on a document line sits in a table
   * that scrolls sideways, and anything drawn inside that table is cut off at
   * its edge — which left a dropdown showing one and a half rows.
   */
  const place = () => {
    const rect = field.current?.getBoundingClientRect();
    if (rect) setAt(below(rect));
  };

  // True only once this is running in a browser. Rendered on the server and
  // on the first client pass it is false, so the markup matches and the plain
  // dropdown is what a page without script keeps.
  const live = useSyncExternalStore(NEVER_CHANGES, IN_A_BROWSER, ON_THE_SERVER);

  /**
   * Until this picker changes something itself, the select is left alone. A
   * page is live HTML before it is interactive, and a choice made in that
   * moment — by somebody quick, by a password manager, by a test — is a real
   * choice: writing state over it on the way in would throw it away without
   * a word.
   */
  const [mine, setMine] = useState(false);
  const value = controlled ?? own;

  const flat = useMemo(() => groups.flatMap((group) => group.options), [groups]);
  const chosen = flat.find((option) => option.value === value) ?? null;
  /**
   * Nothing chosen leaves the box empty rather than filled with the words of
   * the blank row. "Select…" sitting in it as a value looks like an answer,
   * and a browser asked to enforce `required` would count it as one.
   */
  const shown = chosen?.label ?? "";

  const matches = useMemo(() => narrow(groups, query), [groups, query]);

  // The blank row is offered while nothing has been typed: it is a choice,
  // not a search result, and "None" matching the letters of "none" would be
  // a coincidence rather than an answer.
  const rows = useMemo(() => {
    const list: { value: string; label: string; act?: () => void; group?: string | null }[] = [];
    if (emptyLabel !== undefined && !query.trim()) list.push({ value: "", label: emptyLabel });
    if (action) list.push({ value: "\u0000action", label: action.label, act: action.onSelect });
    for (const group of matches)
      for (const option of group.options) list.push({ ...option, group: group.label });
    return list;
  }, [emptyLabel, query, action, matches]);

  // State is written into the select only once this picker, or the screen
  // holding it, has something to say about the value.
  useEffect(() => {
    const select = picked.current;
    if (!select || (!mine && controlled === undefined)) return;
    if (select.value !== value) select.value = value;
  }, [value, groups, controlled, mine]);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (box.current?.contains(target) || sheet.current?.contains(target)) return;
      setOpen(false);
    };
    const follow = () => {
      const rect = field.current?.getBoundingClientRect();
      if (rect) setAt(below(rect));
    };
    document.addEventListener("pointerdown", away);
    // Capture, so a scroll inside the table the field sits in counts too.
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [open]);

  const commit = (next: string) => {
    setMine(true);
    if (controlled === undefined) setOwn(next);
    onChange?.(next);
    setQuery("");
    setOpen(false);
  };

  const choose = (row: { value: string; act?: () => void }) => {
    if (row.act) {
      // An action row is not a value: the list closes, the choice stands, and
      // whatever it opens takes over from here.
      setQuery("");
      setOpen(false);
      row.act();
      return;
    }
    commit(row.value);
  };

  const classes =
    "h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:ring-brand-950";

  return (
    <div className="relative" ref={box}>
      {/* The value, and the whole control until the page is live. */}
      <select
        ref={picked}
        name={name}
        // The label belongs to whichever of the two somebody is actually
        // using: once the box is there, the select is out of the way and out
        // of the way of anything reading the page by its labels.
        aria-label={live ? undefined : ariaLabel}
        required={required && !live}
        disabled={disabled}
        defaultValue={value}
        tabIndex={live ? -1 : undefined}
        aria-hidden={live || undefined}
        onChange={(event) => commit(event.target.value)}
        className={
          live
            ? "pointer-events-none absolute inset-0 -z-10 h-full w-full opacity-0"
            : `${classes} ${className}`
        }
      >
        {emptyLabel !== undefined ? <option value="">{emptyLabel}</option> : null}
        {groups.map((group, index) =>
          group.label === null ? (
            group.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))
          ) : (
            <optgroup key={`${group.label}-${index}`} label={group.label}>
              {group.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          ),
        )}
      </select>

      {live ? (
        <>
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-label={ariaLabel}
            autoComplete="off"
            disabled={disabled}
            // Required is carried by the box somebody can see, so a browser
            // that refuses the form puts its message where the eye already is.
            required={required}
            // An optional field says what empty means; a required one says
            // what to do about it.
            placeholder={emptyLabel !== undefined && !required ? emptyLabel : placeholder}
            value={query === "" ? shown : query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
              place();
              setOpen(true);
            }}
            onFocus={(event) => {
              setQuery("");
              setCursor(0);
              place();
              setOpen(true);
              // Selected, so the first letter typed replaces the name that is
              // there rather than landing in the middle of it.
              event.target.select();
            }}
            onBlur={() => setOpen(false)}
            onKeyDown={(event) => {
              // While the list is open these keys belong to it, and to nothing
              // else: a line grid that reads Enter as "move down" would add a
              // row underneath the account somebody just chose.
              if (open && ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) {
                event.stopPropagation();
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (!open) {
                  place();
                  setOpen(true);
                  return;
                }
                const step = event.key === "ArrowDown" ? 1 : -1;
                setCursor((at) => (rows.length === 0 ? 0 : (at + step + rows.length) % rows.length));
                return;
              }
              if (event.key === "Enter") {
                if (!open) return;
                // Only when the list has an answer: Enter on nothing must not
                // submit the form with a stale value showing in the box.
                event.preventDefault();
                const row = rows[cursor];
                if (row) choose(row);
                return;
              }
              if (event.key === "Escape") {
                if (!open) return;
                event.preventDefault();
                setQuery("");
                setOpen(false);
              }
            }}
            className={`${classes} ${className}`}
          />
          {open && at
            ? createPortal(
            <ul
              ref={sheet}
              id={listId}
              role="listbox"
              style={{ position: "fixed", left: at.left, width: at.width, top: at.top, bottom: at.bottom }}
              className="z-50 max-h-64 overflow-auto rounded-md border border-slate-200 bg-white py-1 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
            >
              {rows.length === 0 ? (
                <li className="px-2 py-1.5 text-slate-500 dark:text-slate-400">
                  Nothing matches “{query.trim()}”
                </li>
              ) : (
                rows.map((row, index) => (
                  <li key={`${row.value}-${index}`}>
                    {/* Where in the chart this sits — "Assets", "Expenses" —
                        printed once above the first of its rows. A purchase
                        coded to an asset is not an expense, and the heading is
                        what makes that obvious while choosing. */}
                    {row.group && row.group !== rows[index - 1]?.group ? (
                      <p className="px-2 pt-2 pb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
                        {row.group}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      role="option"
                      aria-selected={row.value === value}
                      // Mouse down would blur the box first and close the list
                      // out from under the click.
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setCursor(index)}
                      onClick={() => choose(row)}
                      className={`block w-full px-2 py-1.5 text-left ${
                        index === cursor
                          ? "bg-brand-50 text-brand-900 dark:bg-brand-950 dark:text-brand-100"
                          : "text-slate-800 dark:text-slate-100"
                      } ${row.value === value ? "font-medium" : ""}`}
                    >
                      {row.label}
                    </button>
                  </li>
                ))
              )}
            </ul>,
            document.body,
              )
            : null}
        </>
      ) : null}
    </div>
  );
}

/**
 * The same picker, taking the `<option>`s a screen already writes.
 *
 * Most pickers in the app are a `<Select>` with a handful of options written
 * out beside the query that fetched them. Rewriting each one as data would
 * have meant touching every screen twice: this reads the options it is
 * handed, so a dropdown becomes searchable by changing the tag around them.
 * A leading blank option becomes the "nothing chosen" row, exactly as it
 * reads in the markup.
 */
export function SearchableSelect({
  children,
  ...rest
}: Omit<Parameters<typeof SearchSelect>[0], "groups" | "emptyLabel"> & {
  children: ReactNode;
}) {
  const { groups, emptyLabel } = fromChildren(children);
  return <SearchSelect groups={groups} emptyLabel={emptyLabel} {...rest} />;
}

function fromChildren(children: ReactNode): { groups: PickerGroup[]; emptyLabel?: string } {
  const groups: PickerGroup[] = [];
  let emptyLabel: string | undefined;
  let loose: PickerOption[] | null = null;

  const text = (node: ReactNode): string =>
    Children.toArray(node)
      .map((child) =>
        typeof child === "string" || typeof child === "number"
          ? String(child)
          : isValidElement(child)
            ? text((child.props as { children?: ReactNode }).children)
            : "",
      )
      .join("");

  const option = (element: ReactElement): PickerOption => {
    const props = element.props as { value?: string | number; children?: ReactNode };
    return { value: String(props.value ?? ""), label: text(props.children) };
  };

  for (const child of Children.toArray(children)) {
    if (!isValidElement(child)) continue;
    if (child.type === "optgroup") {
      const props = child.props as { label?: string; children?: ReactNode };
      loose = null;
      groups.push({
        label: props.label ?? null,
        options: Children.toArray(props.children)
          .filter(isValidElement)
          .map((node) => option(node)),
      });
      continue;
    }
    if (child.type !== "option") continue;
    const row = option(child);
    // A blank first row is the picker's way of saying "nothing yet": it is
    // the words of an empty field, not something to search through.
    if (row.value === "" && emptyLabel === undefined && groups.length === 0 && !loose) {
      emptyLabel = row.label;
      continue;
    }
    if (!loose) {
      loose = [];
      groups.push({ label: null, options: loose });
    }
    loose.push(row);
  }

  return { groups, emptyLabel };
}
