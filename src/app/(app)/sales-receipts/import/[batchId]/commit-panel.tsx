"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Field, Select } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { accountGroups } from "@/components/picker-options";
import type { AccountGroup } from "@/lib/ledger/coding-accounts";

type AccountOption = { id: string; code: string; name: string };
type Category = {
  category: string;
  rowCount: number;
  accountId: string | null;
};
type CommitProgress = {
  imported: number;
  remaining: number;
  failed: { rowNumber: number; message: string }[];
  done: boolean;
};

/** The server's own no — not worth asking twice. */
class Refused extends Error {}

/**
 * What to show when the answer was not ours.
 *
 * A host that kills a function answers with its own page, and a wall of HTML
 * in a red box tells a reader nothing. The status is what matters.
 */
function readableError(body: string, status: number): string {
  const text = body
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (status === 504 || /TIMEOUT/i.test(text)) {
    return "That batch of rows took too long and the server cut it off";
  }
  if (!text || text.length > 200 || /^<|<!doctype/i.test(body.trim())) {
    return `The server answered ${status}`;
  }
  return text;
}

/** How the money arrived. The sheet has no column for it, so one answer. */
const METHODS = [
  { value: "CASH", label: "Cash" },
  { value: "BANK_TRANSFER", label: "Bank transfer" },
  { value: "CHECK", label: "Check" },
  { value: "WISE", label: "Wise" },
  { value: "OTHER", label: "Other" },
] as const;

/**
 * Mapping the sheet's categories, saying where the money went, and running the
 * commit (SPEC §8.3).
 *
 * The commit is a loop rather than one request, because each row is three real
 * postings — the sale, its number, and the payment that settles it — and five
 * hundred of them do not fit in the sixty seconds a serverless function gets.
 * Each call does a chunk and says what is left; this keeps calling until it is
 * done, and shows how far it has got — an import that looks frozen for a
 * minute is one somebody reloads halfway through.
 *
 * Rows already imported are skipped by the server, so a reload, a dropped
 * connection or a second press continues rather than duplicating.
 *
 * Where the money went is asked once for the file, and per word where the
 * sheet carries a DEPOSITED TO column of its own — mapped exactly as the
 * income categories are, because "Bank" means something specific in this book
 * and nothing in general. The file-wide answer is asked for only when some row
 * leaves the column blank, because that is the only thing it is for.
 *
 * The expense panel's mirror image, with one difference worth saying out loud.
 * Its new-vendor box starts unticked; this one starts ticked, because a sale
 * paid in cash by somebody who has never bought before is an ordinary
 * Tuesday, not a decision to weigh. Untick it to stop and check the spelling
 * instead — the list below is there to be read.
 */
export function CommitPanel({
  batchId,
  categories,
  accounts,
  depositAccounts,
  depositCategories,
  blankDepositCount,
  defaultDepositAccountId,
  newCustomers,
  importableCount,
  errorCount,
  currency,
  total,
}: {
  batchId: string;
  categories: Category[];
  /** What a sale can be credited to, grouped by where it sits in the chart. */
  accounts: AccountGroup[];
  /** Cash and undeposited funds: where the money can have landed. */
  depositAccounts: AccountOption[];
  /** The sheet's own DEPOSITED TO words, where it has that column. */
  depositCategories: Category[];
  /** Rows that left it blank, and so fall back on the one answer below. */
  blankDepositCount: number;
  defaultDepositAccountId: string | null;
  /** Names in the sheet that are not customers yet. */
  newCustomers: { name: string; rowCount: number }[];
  /**
   * Rows that will post once every category here has an account — the count
   * the button promises. Rows broken in some other way are not in it.
   */
  importableCount: number;
  errorCount: number;
  currency: string;
  total: string;
}) {
  const router = useRouter();
  const [map, setMap] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      categories.map((entry) => [entry.category, entry.accountId ?? ""]),
    ),
  );
  const [depositMap, setDepositMap] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      depositCategories.map((entry) => [entry.category, entry.accountId ?? ""]),
    ),
  );
  const [depositAccountId, setDepositAccountId] = useState(
    defaultDepositAccountId ?? "",
  );
  const [method, setMethod] = useState<string>("CASH");
  // Ticked: see the note above. Unticking holds those rows back rather than
  // posting them to nobody, because a sale has to say whose it is.
  const [createCustomers, setCreateCustomers] = useState(true);
  const [running, setRunning] = useState(false);
  const [imported, setImported] = useState(0);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [failed, setFailed] = useState<
    { rowNumber: number; message: string }[]
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(0);
  const [stalled, setStalled] = useState(false);
  const [done, setDone] = useState(false);

  const unmapped = categories.filter((entry) => !map[entry.category]);
  const unmappedDeposits = depositCategories.filter(
    (entry) => !depositMap[entry.category],
  );
  // Only asked for when something will actually fall back on it.
  const needsFallback = blankDepositCount > 0;
  const newRowCount = newCustomers.reduce(
    (sum, entry) => sum + entry.rowCount,
    0,
  );
  const waitingOnNames = newCustomers.length > 0 && !createCustomers;
  // Rows whose customer does not exist yet are held back when the box is
  // unticked, so the button has to promise fewer of them.
  const willImport = waitingOnNames
    ? Math.max(0, importableCount - newRowCount)
    : importableCount;
  const ready =
    unmapped.length === 0 &&
    unmappedDeposits.length === 0 &&
    (!needsFallback || depositAccountId !== "") &&
    accounts.length > 0 &&
    willImport > 0;

  /**
   * One chunk, retried if the request itself fails.
   *
   * A chunk can die for reasons that have nothing to do with the file: the
   * host killing a function that ran long, a phone changing network, a
   * gateway hiccup. None of that undoes what posted — rows are marked as they
   * go — so the right answer is to ask again rather than to stop a job that is
   * half done and make somebody work out where it got to.
   */
  const chunk = async (): Promise<CommitProgress> => {
    let lastMessage = "The server could not be reached";
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) {
        setRetrying(attempt);
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      }
      try {
        const response = await fetch(
          `/sales-receipts/import/${batchId}/commit`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              accountMap: map,
              depositMap,
              // Sent only when it is wanted: an empty string is a refusal on
              // the server, and a sheet that answers for every row never
              // needed one.
              depositAccountId: needsFallback ? depositAccountId : null,
              method,
              createCustomers,
            }),
          },
        );
        if (response.ok) {
          setRetrying(0);
          return (await response.json()) as CommitProgress;
        }
        const message = readableError(await response.text(), response.status);
        // A refusal is the server's answer and asking again will not change
        // it; anything else is the plumbing, and worth another go.
        if (response.status < 500) throw new Refused(message);
        lastMessage = message;
      } catch (caught) {
        if (caught instanceof Refused) throw caught;
        lastMessage = caught instanceof Error ? caught.message : String(caught);
      }
    }
    throw new Error(
      `${lastMessage} — nothing was lost; press Resume to carry on.`,
    );
  };

  const run = async () => {
    setRunning(true);
    setError(null);
    setStalled(false);
    setFailed([]);
    // Resuming continues the count rather than starting it again: what is
    // recorded is recorded, whatever happened to the connection.
    let total = imported;
    try {
      // Keep asking for another chunk until the server says it is finished.
      for (;;) {
        const progress = await chunk();

        total += progress.imported;
        setImported(total);
        setRemaining(progress.remaining);
        if (progress.failed.length > 0) {
          setFailed((current) => [...current, ...progress.failed]);
        }
        // A chunk that neither imported nor refused a row made no progress at
        // all, and asking again would loop forever.
        if (
          progress.done ||
          (progress.imported === 0 && progress.failed.length === 0)
        ) {
          setDone(progress.done);
          break;
        }
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setStalled(true);
    } finally {
      setRunning(false);
      setRetrying(0);
      router.refresh();
    }
  };

  if (done) {
    return (
      <Alert tone="success">
        <strong className="block">Imported {imported} sales receipts.</strong>
        <span className="mt-1 block text-sm">
          Each one is recorded as a sale with its own number and the payment
          that settled it the same day, so none of them shows as owing.{" "}
          {errorCount > 0
            ? `${errorCount} rows were left behind — download the rejects below, fix them and upload again.`
            : ""}
        </span>
      </Alert>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="mb-1 text-sm font-semibold">
          Which income account is each category?
        </h2>
        <p className="mb-3 text-xs text-slate-500">
          Chosen once. The answer is remembered against the account, so the next
          sheet that says the same word maps itself.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {categories.map((entry) => (
            <Field
              key={entry.category}
              label={entry.category || "(blank)"}
              hint={`${entry.rowCount} row${entry.rowCount === 1 ? "" : "s"}`}
            >
              <SearchSelect
                ariaLabel={`Account for ${entry.category || "(blank)"}`}
                groups={accountGroups(accounts)}
                value={map[entry.category] ?? ""}
                onChange={(accountId) =>
                  setMap((current) => ({
                    ...current,
                    [entry.category]: accountId,
                  }))
                }
                emptyLabel="Select an account…"
                placeholder="Type to find an account"
              />
            </Field>
          ))}
        </div>
      </div>

      {depositCategories.length > 0 ? (
        <div>
          <h2 className="mb-1 text-sm font-semibold">
            Where did the money go?
          </h2>
          <p className="mb-3 text-xs text-slate-500">
            What the sheet&rsquo;s DEPOSITED TO column says, mapped to real
            accounts. Remembered against the account, like the categories above.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {depositCategories.map((entry) => (
              <Field
                key={entry.category}
                label={entry.category}
                hint={`${entry.rowCount} row${entry.rowCount === 1 ? "" : "s"}`}
              >
                <Select
                  value={depositMap[entry.category] ?? ""}
                  onChange={(event) =>
                    setDepositMap((current) => ({
                      ...current,
                      [entry.category]: event.target.value,
                    }))
                  }
                >
                  <option value="">Select an account…</option>
                  {depositAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.code} — {account.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {needsFallback ? (
          <Field
            label={
              depositCategories.length > 0
                ? "Deposited into, where the sheet is blank"
                : "Deposited into"
            }
            hint={
              depositCategories.length > 0
                ? `${blankDepositCount} ${
                    blankDepositCount === 1 ? "row leaves" : "rows leave"
                  } DEPOSITED TO empty. Those post as received into this account.`
                : "Every row posts as received into this account. The sheet names none, so one answer covers the file."
            }
          >
            <Select
              value={depositAccountId}
              onChange={(event) => setDepositAccountId(event.target.value)}
            >
              <option value="">Select an account…</option>
              {depositAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.code} — {account.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field
          label="Paid by"
          hint="Recorded on each payment. It does not change the posting."
        >
          <Select
            value={method}
            onChange={(event) => setMethod(event.target.value)}
          >
            {METHODS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {newCustomers.length > 0 ? (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={createCustomers}
            onChange={(event) => setCreateCustomers(event.target.checked)}
            className="mt-0.5 size-4"
          />
          <span>
            Create {newCustomers.length} new customer
            {newCustomers.length === 1 ? "" : "s"} for {newRowCount} row
            {newRowCount === 1 ? "" : "s"}.
            <span className="mt-1 block text-xs text-slate-500">
              {newCustomers
                .slice(0, 8)
                .map((entry) => `${entry.name} (${entry.rowCount})`)
                .join(", ")}
              {newCustomers.length > 8
                ? `, and ${newCustomers.length - 8} more`
                : ""}
            </span>
            <span className="block text-xs text-slate-500">
              Check the spelling first — a typo makes a second customer. Untick
              this and those rows wait behind, because a sale has to say whose
              it is.
            </span>
          </span>
        </label>
      ) : null}

      {error ? (
        <Alert tone="error">
          <strong className="block">{error}</strong>
          <span className="mt-1 block text-sm">
            {imported > 0
              ? `${imported} sales are already recorded and will not be imported twice. `
              : ""}
            Press Resume to carry on from where it stopped.
          </span>
        </Alert>
      ) : null}

      {failed.length > 0 ? (
        <Alert tone="warning">
          <strong className="block">{failed.length} rows were refused.</strong>
          <ul className="mt-1 space-y-0.5 text-sm">
            {failed.slice(0, 5).map((row) => (
              <li key={row.rowNumber}>
                Row {row.rowNumber}: {row.message}
              </li>
            ))}
          </ul>
          {failed.length > 5 ? (
            <span className="mt-1 block text-sm">
              and {failed.length - 5} more.
            </span>
          ) : null}
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
        <Button type="button" onClick={run} disabled={!ready || running}>
          {running
            ? retrying > 0
              ? `Interrupted — trying again (${retrying} of 3)`
              : `Importing… ${imported} done${remaining !== null ? `, ${remaining} to go` : ""}`
            : stalled
              ? `Resume — ${remaining ?? 0} still to import`
              : `Import ${willImport} sale${willImport === 1 ? "" : "s"} · ${currency} ${total}`}
        </Button>
        {!ready && !running ? (
          <span className="text-xs text-slate-500">
            {accounts.length === 0
              ? "This book has no accounts to credit these sales to."
              : unmapped.length > 0
                ? `Map ${unmapped.length} more categor${unmapped.length === 1 ? "y" : "ies"} first.`
                : unmappedDeposits.length > 0
                  ? `Say which account ${unmappedDeposits.map((entry) => `"${entry.category}"`).join(", ")} means.`
                  : needsFallback && depositAccountId === ""
                    ? "Say where the money was deposited."
                    : waitingOnNames
                      ? "Every remaining row is for a customer that does not exist yet — tick the box above to create them."
                      : "No rows are ready to import."}
          </span>
        ) : null}
      </div>
    </div>
  );
}
