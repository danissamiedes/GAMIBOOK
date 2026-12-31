"use client";

import { useState } from "react";
import { SearchableSelect } from "@/components/search-select";
import { Field, Input, Select } from "@/components/ui";

type Option = { id: string; code: string; name: string };

/**
 * "Record as", and the one field that depends on the answer.
 *
 * A direct expense has already been paid, so it says what it was paid from. A
 * bill has not, so it says when it falls due. They are never both true, and
 * showing both put a required Paid from on a form recording something nobody
 * has paid — which either posts money out of an account it never left, or
 * refuses to save for a reason that is not on the screen.
 *
 * The field that does not apply is removed rather than disabled, so it is not
 * submitted at all and the server sees exactly what was asked for.
 *
 * This is the only part of the expense form that has to live in the browser.
 * Everything else around it stays server-rendered.
 */
export function ExpenseKindFields({
  initialKind,
  paymentAccounts,
  defaultPaymentAccountId,
  defaultDueDate = "",
}: {
  initialKind: "DIRECT" | "BILL";
  paymentAccounts: Option[];
  defaultPaymentAccountId?: string | null;
  defaultDueDate?: string;
}) {
  const [kind, setKind] = useState<"DIRECT" | "BILL">(initialKind);

  return (
    <>
      <Field label="Record as">
        <Select
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value === "BILL" ? "BILL" : "DIRECT")}
        >
          <option value="DIRECT">Direct expense — already paid</option>
          <option value="BILL">Bill — owed, pay later</option>
        </Select>
      </Field>

      {kind === "BILL" ? (
        <Field label="Due date" hint="When it falls due. The vendor is required for a bill.">
          <Input type="date" name="dueDate" defaultValue={defaultDueDate} />
        </Field>
      ) : (
        <Field label="Paid from" hint="The account the money actually left.">
          <SearchableSelect
            name="paymentAccountId"
            defaultValue={defaultPaymentAccountId ?? paymentAccounts[0]?.id}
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
    </>
  );
}
