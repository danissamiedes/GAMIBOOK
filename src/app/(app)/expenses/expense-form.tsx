import type { ReactNode } from "react";
import { SearchableSelect } from "@/components/search-select";
import Link from "next/link";
import { isoDate, today } from "@/lib/dates";
import { ExpenseKindFields } from "@/components/expense-kind-fields";
import { firstCodingAccount, type AccountGroup } from "@/lib/ledger/coding-accounts";
import { CodingLineEditor, type CodingLine } from "@/components/coding-line-editor";
import type { ClassOption } from "@/lib/classes/classes";
import { Button, Card, Field, Input } from "@/components/ui";
import { PartyQuickAdd } from "@/components/party-quick-add";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";

type Option = { id: string; code: string; name: string };
type Party = { id: string; name: string; defaultCurrency: string };

export type ExpenseFormValues = {
  id: string;
  kind: "DIRECT" | "BILL";
  date: Date;
  dueDate: Date | null;
  vendorId: string | null;
  description: string;
  reference: string | null;
  currency: string;
  fxRate: string;
  /** What it was split across. A single-account expense has one. */
  lines: CodingLine[];
  paymentAccountId: string | null;
  receiptUrl: string | null;
};

/**
 * The one form that records and corrects an expense (SPEC §8.2).
 *
 * It is the same fields in the same order wherever it is used — a direct
 * expense, a supplier's bill, a consultant's bill, new or being corrected —
 * because the alternative is four forms that drift apart, and a person who
 * has to find "Reference" again on every screen.
 *
 * It renders on a screen of its own rather than in a column beside a list.
 * A form squeezed next to a hundred rows is a form people mis-type into, and
 * on a phone it sits below them where nobody scrolls.
 */
export function ExpenseForm({
  action,
  kind,
  kindChoice = false,
  editing,
  prefill,
  hiddenFields,
  intro,
  after,
  submitLabel,
  cancelLabel = "Cancel",
  compact = false,
  parties,
  partyLabel,
  partyKind = "REGULAR",
  partyRequired,
  referenceLabel = "Reference",
  referenceHint = "Required — the OR, invoice or cheque number this comes from.",
  accounts,
  classes = [],
  paymentAccounts,
  baseCurrency,
  cancelHref,
  showFileLink = true,
  startingFrom,
}: {
  action: (formData: FormData) => void;
  /** Fixed when `kindChoice` is false; the starting choice when it is true. */
  kind: "DIRECT" | "BILL";
  /**
   * Whether the person picks between a direct expense and a bill on this
   * form, rather than the screen having decided. True on the receipt queue,
   * where one photograph might be either, and false on the screens that are
   * already called "New bill" or "New expense".
   */
  kindChoice?: boolean;
  editing: ExpenseFormValues | null;
  /**
   * Values to start a *new* document from — a receipt that has been read, say.
   * Separate from `editing` because nothing here has posted: there is no entry
   * to reverse and no warning to show, only fields filled in ahead of someone
   * checking them.
   */
  prefill?: Partial<ExpenseFormValues> | null;
  /** Ids the surrounding screen needs back with the submission. */
  hiddenFields?: Record<string, string>;
  /** Shown above the fields — what was suggested and why, for instance. */
  intro?: ReactNode;
  /** Shown below the form. The receipt queue puts its Reject control here. */
  after?: ReactNode;
  submitLabel?: string;
  cancelLabel?: string;
  /** For a host narrower than a page of its own; see `CodingLineEditor`. */
  compact?: boolean;
  parties: Party[];
  partyLabel: string;
  /** Which list "+ New" adds to: a supplier, or somebody on the time clock. */
  partyKind?: "REGULAR" | "CONSULTANT";
  partyRequired: boolean;
  /**
   * What the reference is called on this screen. A cheque has a number and
   * calling it "Reference" there means somebody has to work out that the two
   * words mean the same box; the field itself is unchanged, because a cheque
   * number *is* the reference the payment comes from.
   */
  referenceLabel?: string;
  referenceHint?: string;
  /** The whole chart, grouped — not only the expense accounts (SPEC §8.2). */
  accounts: AccountGroup[];
  /** This book's classes. Empty and the Class column is not rendered. */
  classes?: ClassOption[];
  paymentAccounts: Option[];
  baseCurrency: string;
  cancelHref: string;
  showFileLink?: boolean;
  /**
   * A forwarded email this is being entered from (SPEC §8.2 extension).
   * Its subject and Drive link fill the form in as a starting point, and
   * its id rides along so the inbox row is crossed off on save. Everything
   * remains editable: what arrived by email is a claim, not a figure.
   */
  startingFrom?: {
    messageId: string;
    subject: string;
    fileUrl: string | null;
    from: string;
  } | null;
}) {
  /**
   * What this is recorded in.
   *
   * Not a field any more. An expense is in the company's own currency, and
   * the pair of boxes asking for a currency and a rate was two more things to
   * tab past on every receipt for a case that does not arise. It still rides
   * along hidden, because an expense already recorded in another currency has
   * to be corrected in that currency — re-posting it in the base one would
   * change what it cost without anybody asking for that.
   */
  const currency = editing?.currency ?? prefill?.currency ?? baseCurrency;
  const fxRate = editing?.fxRate ?? prefill?.fxRate ?? "1";
  const foreign = currency !== baseCurrency;

  return (
    <Card>
      {editing ? (
        <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">
          This has already posted. Saving reverses that entry and posts the corrected one, dated
          to the original so the month it belongs to stays right.
        </p>
      ) : null}

      {intro}

      {startingFrom ? (
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">
          From the email <span className="font-medium">{startingFrom.subject}</span>, forwarded
          by {startingFrom.from}. Check every figure against the attachment — nothing was read
          off it.
          {startingFrom.fileUrl ? (
            <>
              {" "}
              <a
                className="underline"
                href={startingFrom.fileUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                Open the file
              </a>
              .
            </>
          ) : null}
        </p>
      ) : null}

      <form action={action} className="space-y-4">
        {/* Only when the screen has already decided. With a choice on the
            form the select carries the value, and a hidden input beside it
            would submit two. */}
        {kindChoice ? null : <input type="hidden" name="kind" value={kind} />}
        {Object.entries(hiddenFields ?? {}).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {editing ? <input type="hidden" name="expenseId" value={editing.id} /> : null}
        {startingFrom ? (
          <input type="hidden" name="inboxMessageId" value={startingFrom.messageId} />
        ) : null}

        <input type="hidden" name="currency" value={currency} />
        <input type="hidden" name="fxRate" value={fxRate} />

        {/* What and when, who, what it was, where it lands, and what it cost. */}
        <div className="grid gap-4 sm:grid-cols-2">
          {kindChoice ? (
            <ExpenseKindFields
              initialKind={kind}
              paymentAccounts={paymentAccounts}
              defaultPaymentAccountId={editing?.paymentAccountId ?? prefill?.paymentAccountId}
              defaultDueDate={
                editing?.dueDate
                  ? isoDate(editing.dueDate)
                  : prefill?.dueDate
                    ? isoDate(prefill.dueDate)
                    : ""
              }
            />
          ) : null}
          <Field label="Date">
            <Input
              type="date"
              name="date"
              defaultValue={isoDate(editing?.date ?? prefill?.date ?? today())}
            />
          </Field>
          <Field label={referenceLabel} hint={referenceHint}>
            <Input
              name="reference"
              required
              defaultValue={editing?.reference ?? prefill?.reference ?? ""}
            />
          </Field>

          <Field
            label={partyLabel}
            hint={
              partyRequired
                ? kind === "BILL"
                  ? "Required — this is who you owe."
                  : "Required — this is who you paid."
                : undefined
            }
          >
            {/* The picker, with "+ New" beside it: a receipt in hand from
                somebody not on the list yet is the commonest reason an
                expense gets coded to the wrong vendor. */}
            <PartyQuickAdd
              name="vendorId"
              kind={partyKind}
              options={parties}
              defaultValue={editing?.vendorId ?? prefill?.vendorId ?? ""}
              required={partyRequired}
              noneLabel={partyRequired ? "Select…" : "None"}
              defaultCurrency={baseCurrency}
              currencies={SUPPORTED_CURRENCIES}
              newHref={partyKind === "CONSULTANT" ? "/consultants/new" : "/vendors/new"}
            />
          </Field>
          {kindChoice ? null : kind === "BILL" ? (
            <Field label="Due date">
              <Input
                type="date"
                name="dueDate"
                defaultValue={editing?.dueDate ? isoDate(editing.dueDate) : ""}
              />
            </Field>
          ) : (
            <Field label="Paid from">
              <SearchableSelect
                name="paymentAccountId"
                defaultValue={editing?.paymentAccountId ?? paymentAccounts[0]?.id}
                required
              >
                {paymentAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} — {account.name}
                  </option>
                ))}
              </SearchableSelect>
            </Field>
          )}

          <div className="sm:col-span-2">
            <Field label="Description">
              <Input
                name="description"
                required
                defaultValue={
                  editing?.description ?? prefill?.description ?? startingFrom?.subject ?? ""
                }
              />
            </Field>
          </div>

          {/* The split. One line is the common case and looks like the single
              account this field used to be; a bill covering two things is two
              lines rather than two documents under one invoice number. */}
          <div className="sm:col-span-2">
            <p className="mb-1 text-sm font-medium">Accounts</p>
            <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
              Where it belongs in the books, and the total. Not every purchase is an expense —
              equipment is an asset, a loan repayment settles a liability.
            </p>
            <CodingLineEditor
              accounts={accounts}
              classes={classes}
              currency={currency}
              defaultAccountId={firstCodingAccount(accounts)}
              initialLines={editing?.lines ?? prefill?.lines}
              compact={compact}
            />
            {foreign ? (
              /* Recorded in another currency before this form stopped asking.
                 Saying so beats a correction that quietly re-rates it. */
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                This was recorded in {currency} at {fxRate} {baseCurrency} per unit, and the
                correction keeps both.
              </p>
            ) : null}
          </div>

          {showFileLink ? (
            <div className="sm:col-span-2">
              <Field
                label="File link"
                hint="Optional. A Google Drive link, say — it becomes a click-through on the list."
              >
                <Input
                  name="fileUrl"
                  type="url"
                  inputMode="url"
                  placeholder="https://drive.google.com/…"
                  defaultValue={
                    editing?.receiptUrl ?? prefill?.receiptUrl ?? startingFrom?.fileUrl ?? ""
                  }
                />
              </Field>
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <Button type="submit">
            {submitLabel ?? (editing ? "Save changes" : "Record it")}
          </Button>
          <Link
            href={cancelHref}
            className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {cancelLabel}
          </Link>
        </div>
      </form>

      {after}
    </Card>
  );
}
