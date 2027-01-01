# DECISIONS.md

Choices made while building Ledger, and why. Anything the spec left to judgment
that turned out to matter belongs here.

## Answered by the user — 2026-08-20

The eight open questions in SPEC.md §16 were put to the user and answered. The
answers are recorded in §16 itself; this is the short form, plus what each one
changed in the spec.

| #   | Question                  | Answer                                                         | Changed                                                                                                            |
| --- | ------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1   | Base currency             | **PHP**, clients invoiced in PHP **or USD**                    | §5 rewritten: FX is live on the receivables side, dormant on payables. Seed gains a USD invoice in the PHP company |
| 2   | Sales tax / VAT           | None charged; build `TaxRate` and leave it unused              | No change — this was the spec default                                                                              |
| 3   | Consultant classification | Contractors, no withholding                                    | No change — spec default                                                                                           |
| 4   | Existing data             | ~~Migrate the spreadsheet history~~ → **revised 2026-08-21: no history to bring in** | §4.4 documented but not built; acceptance criterion 16 retired                                    |
| 5   | Fiscal year               | January start                                                  | No change — spec default                                                                                           |
| 6   | Approval flow             | No separate approver                                           | No change — spec default                                                                                           |
| 7   | Excel import layout       | **Match the user's existing spreadsheet**                      | §8.3 column table marked provisional; columns must live in one map driving template + parser                       |
| 8   | Bulk send grouping        | One email per work order                                       | No change — spec default; combine toggle still built                                                               |

### Consequence worth restating

Answer 1 inverts the FX assumption the spec was written under. Consultants being
paid in PHP does **not** mean FX only touches the payables side — with PHP as
base currency, consultant payments never convert at all, and the only live FX in
the production company is a **USD client invoice settled at a different rate**.
The A/R control account clears to zero only because the receivable is relieved at
the historic invoice rate (SPEC §4.3). That is the path to test hardest.

## Import layout received — 2026-08-21

The user supplied their real work order spreadsheet. SPEC §8.3 is now written to
it rather than to an invented column set.

Layout: `Work Order Date | Consultant Name | Line No. | Description | Account |
Quantity | Rate | Amount`.

Three things it changed:

1. **Grouping is a `Line No.` run, not a ref column.** `Line No. = 1` opens a
   new work order for that consultant; 2, 3, … attach to it. Tracked per
   consultant so rows may interleave.
2. **Each line names its own account.** One work order can debit Consultant Fees
   on one line and Supplies Expense on another, so §4.3's work order posting
   rule now reads "DR line account(s)" rather than a single consultant cost
   account.
3. **Negative lines are normal.** A cash advance recovery appears as
   `(3,000.00)`. Negative lines post as a credit to their own account; the net
   total must still be greater than zero or it is not a payable.

Numbering: work order sequence starts at **WO1001**, prefix and start value
being company settings. Allocation stays on approval (gap-free); drafts show the
next number as a clearly-marked preview rather than reserving it.

### Two follow-ups answered — 2026-08-21

- **Numbering stays on approval.** Imported drafts carry no number; the preview
  shows the numbers they will take, marked provisional. Keeps the sequence
  gap-free when drafts are discarded. (The alternative — numbering at import —
  was offered and declined.)
- **A/P posts on the sheet's Work Order Date**, not on the approval click.
  `approvedAt` now defaults to the work order's `issueDate`, so approving August
  work in September books the expense in August. A date inside a closed period
  fails that row and leaves the rest of the batch alone.

### Open coding point, flagged not decided

In the sample, the `Cash Advances` line is coded to **Consultant Fees**, which
credits that account and reduces reported consultancy expense — correct only if
the advance is a discount on the work. If the advance is cash already paid to
the consultant, the line should name an **Advances to Consultants** asset
account so the advance clears and expense stays whole. The importer posts to
whatever the column says; the validation report will show a soft notice when a
negative line is coded to an income-statement account. Raised with the user;
left to their per-row judgement.

## Outstanding inputs

Neither blocks the phase it sits in, but both block go-live:

- ~~**The historical spreadsheet and the books' start date**~~ — resolved
  2026-08-21: **there is none.** The books start empty, so §4.4 is not built and
  acceptance criterion 16 is retired rather than unmet. Going live is opening
  balances at a chosen date, which already works.
- ~~The work order spreadsheet~~ — received 2026-08-21, see above.

Nothing now blocks go-live except connecting Gmail, and that only blocks
*delivery*: every other part of sending — composing, attaching, previewing,
logging, the bulk send screen — works in dry run and is tested.

## Build decisions

### Phase 2 — the ledger (2026-08-21)

**Database triggers, not just service checks.** SPEC §4.2 asks for the hard
rules "in code and with a DB constraint or trigger where you can". All of it is
in the database: CHECK constraints for non-negative amounts and one side per
line, deferred constraint triggers for "at least two lines" and "debits equal
credits", and BEFORE triggers making posted entries and lines immutable. The
service produces the readable error; the database is why the rule holds. A test
asserts every trigger is enabled, because a disabled trigger is silent — the
books would keep accepting writes and nothing would look wrong until a report
did not balance.

**Test teardown uses TRUNCATE.** The first version disabled the immutability
triggers to clear fixtures, and a crash between disable and re-enable left one
switched off in the test database — the exact hole the trigger exists to close.
TRUNCATE does not fire row-level triggers, so teardown never touches them.

**Opening balances are entered on each account's normal side.** A positive
figure against a bank account is a debit and against a credit card a credit,
matching the statement being copied from; a negative figure flips sides, for an
overdrawn account. Income and expense accounts are refused outright — prior-year
results belong in retained earnings, computed at report time (SPEC §12.2).

**`Advances to Consultants` (1200) is in the default chart of accounts.** It is
the account a `Cash Advances` import line should name if the advance is cash
already paid and being recovered, rather than a discount on the work — see the
open coding point above.

**Reversal links forward, not backward.** The original entry gets
`reversedByEntryId`; that single column is the one field the immutability
trigger allows to change, so the audit trail reads in both directions without
making entries editable.

## Section access, vendor kinds and sales orders — 2026-08-21

The user asked for the app to be divided into Sales, Consultant and Regular
Vendor sections, with access filtered per user, and for vendors to be classified
as one or the other. Four questions were put to them and answered:

| Question                            | Answer                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| One vendor list or two tables?      | **One `Vendor` table with `kind` = CONSULTANT \| REGULAR**                        |
| How should sections work?           | **Per-user grants on top of the role**, enforced in nav, route and data layer     |
| What is a Sales Order?              | **Non-posting; converts to a draft invoice.** Revenue is recognised only on issue |
| What can the Vendors section reach? | Bills and payments, **plus direct expense entry**                                 |

SPEC §2.1 (new), §6 (rewritten), §7.1a (new), §12.6, §12.8, Phases 1/3/4 and the
acceptance criteria were updated to match.

**Sections are a second axis, not a replacement for roles.** The role says how
much someone can do; the section says which part of the business they can see.
An OWNER implicitly holds every section and cannot have one removed — someone
has to be able to see the whole business. A CONSULTANT holds none; the time
clock is that role's only screen, not a section.

**The guard lives in the data layer.** `withSectionScope()` throws a
`SectionError`, and every page and action obtains its scope through it. The nav
only shows what the membership holds and a refused page redirects to a plain
explanation, but neither of those is the protection: a vendors-only user who
types an invoice URL is refused by the scope, not by the menu. The test proves
exactly that, by ID.

**Retrofit, not a rewrite.** Phases 1–3 were already built against
`financialScope()`; each screen now names its section instead. Sales screens
take `SALES`, the ledger and reports `REPORTS`, chart of accounts and company
settings `SETTINGS`. The dashboard stays role-only and will show per-section
tiles.

### Phase 4 — money out (2026-08-21)

**One `PayableStatus` enum for work orders and bills.** SPEC §8.1 names the
open state `APPROVED` on a work order and §8.2 names it `OPEN` on a bill. They
are the same state, so the enum has one value, `APPROVED`, and the expenses
screen labels it "open". Two enums differing by a synonym would be a trap for
whoever writes the next status check.

**The work order's A/P entry is dated the work order date.** `approvedAt`
defaults to the document's own `issueDate` rather than today, per the user's
answer of 2026-08-21, so approving August work in September still books the
expense in August. A date inside a closed period fails that document alone.

**Deduction lines post to their own account.** A negative line credits the
account its row names instead of debiting a negative amount, which keeps the
entry legal and makes a `Cash Advances` line coded to `Advances to Consultants`
clear the advance while leaving consultant expense whole. A work order netting
to zero or less is refused: that is a receivable, not a payable.

**`JournalLine.consultantId` was dropped.** With consultants inside the vendor
table, the party dimension on payables is `vendorId` alone. Two nullable columns
meaning the same thing would drift.

**A/P aging does not claim to tie when filtered.** Unfiltered, it is checked
against the A/P control account like A/R is. Filtered to one kind it returns
`tiesToLedger: null` and the report says it is showing a subset, rather than
displaying a mismatch that is not a mismatch.

### Phase 5 — reports (2026-08-21)

**Retained earnings are computed, never posted.** The Balance Sheet takes the
Retained Earnings account's own balance — which only a migration entry ever
touches — and adds income less expenses for every posting dated before the
fiscal year containing the as-of date. The report shows both parts separately so
the figure can be checked. A test spans a fiscal-year boundary and asserts the
prior year's profit appears in retained earnings while the account itself holds
zero; without that test the bug is invisible in seed data that spans months.

**Aging reports check themselves against the ledger.** A/R and A/P aging are
built from open documents, because buckets need due dates the ledger does not
carry. Each report then compares its total to the control account balance and
says so when they differ, rather than presenting a figure nobody can tie out.
A/P filtered to one vendor kind reports `tiesToLedger: null` instead of a false
mismatch.

**Every report is a URL.** Date ranges and presets are plain GET forms, so a
report can be bookmarked, shared, or linked from a drill-down and come back the
same. Drill-down passes the report's own period through to the account detail.

**The seed tells a true story.** Building the Balance Sheet exposed a negative
Advances to Consultants balance: the fixture recovered a cash advance that had
never been paid out. The seed now posts the advance first, so the deduction line
clears it to zero — a fixture that models something impossible is worse than no
fixture.

### Phase 6 — time tracking (2026-08-21)

**Nothing hardcodes +8.** Asia/Manila has no daylight saving, which is the
simplification the spec points out, but every conversion goes through the IANA
zone via `date-fns-tz`. A test asserts 09:00 in New York maps to different UTC
instants in January and July, so the layer stays correct if a company ever runs
its clock somewhere that observes DST.

**The work day is where the shift started.** Grouping, daily totals and filters
all key on the local calendar date of `clockInAt`. A shift from 23:30 to 01:15
contributes all 105 minutes to the day it began and nothing to the next — its
minutes are never split across two days. Tested directly, and the seed contains
one so the grid shows it.

**An admin edit cannot be saved without a reason**, and the original clock-in
and clock-out are kept the first time a row is changed. A consultant can flag a
row but never change a recorded time.

**Auto-close stops the clock at the limit, not at "now".** A shift left running
is closed exactly `maxShiftHours` after it started and flagged for review — a
guess presented as a guess, rather than a plausible-looking finish time nobody
verified.

**The scheduler does not start itself on import.** `SCHEDULER_ENABLED=true`
turns it on, and the jobs are plain functions taking no scheduler state. Two app
instances would otherwise run every job twice, and Phase 8's recurring invoices
must not issue twice.

### Sales orders, sales-by-customer, consultant bills (2026-08-21)

Built to close the three gaps between the user's section description and what
existed. Section access itself was already in place.

**A sales order posts nothing, and the UI says so.** Confirming allocates a
number from its own `SO` sequence; converting creates a **draft** invoice and
links the two. A test asserts the P&L shows zero income after confirmation and
the invoiced amount only after the invoice is issued. The list shows a
"confirmed and not yet invoiced" total with a note that it is deliberately
absent from the P&L — agreed work is not revenue.

**One order becomes one invoice.** Partial invoicing is out of scope for the
MVP; the spec says so and the code refuses a second conversion rather than
silently creating two.

**Consultant bills are the same document as vendor bills.** An `Expense` with
`kind = BILL` against a `CONSULTANT` vendor, hitting the same A/P and settled by
the same `BillPayment`. Only the section differs, and the filtering is in the
query on both sides: the Vendors expenses list now explicitly excludes
consultant-owned bills, so the sections genuinely cannot see each other's
parties.

**Sales-by-customer excludes drafts and voids**, because neither is a sale, and
converts foreign-currency invoices at their own rate — the rate they sit in the
ledger at, not today's.

### Phase 7 — documents and email (2026-08-21)

**React-PDF, not headless Chrome.** SPEC §11 leaves the choice open and §13
notes that a Vercel deployment would need an external PDF service because
headless Chrome does not fit its runtime. Rendering with `@react-pdf/renderer`
removes that constraint entirely: no browser in the container, no separate
service, and the same code path in development and production. The cost is that
templates are React-PDF primitives rather than HTML, which for three documents
is a fair trade.

**One template for all three documents.** An invoice, a work order and a receipt
differ in their heading, fields and totals, not in their shape. They share
`DocumentPdf` and differ in the data handed to it, so branding and layout
changes land on all three at once.

**A draft work order's filename carries a short id.** `WorkOrder-DRAFT-a1b2c3-
abigail.pdf` rather than `WorkOrder-DRAFT-abigail.pdf`: two drafts for the same
consultant in one bulk email would otherwise produce the same attachment name
and one would silently vanish. Tested.

**Envelope encryption for refresh tokens.** A fresh data key encrypts the token
and the environment key encrypts the data key. Rotating the environment key
means re-wrapping short data keys rather than re-encrypting every secret, and
the environment key never directly touches a stored secret. Tampered ciphertext
throws rather than returning garbage — AES-GCM, authenticated.

**MIME is built by hand.** Gmail's API takes a base64url-encoded RFC 5322
message; a mailer library exists mostly to open SMTP connections, which this
never does. Non-ASCII subjects are RFC 2047 encoded so an accented name is not
mangled.

**Retry only what is worth retrying.** 429 and 5xx back off and retry up to
three times; a 4xx is recorded as failed immediately, because a rejected address
will not fix itself. A revoked grant flips the connection to "reconnect
required" so the UI can say so rather than failing silently on every send.

**`lastEmailedAt` is stamped only on success.** A failed send leaves the
document reading as not sent — otherwise the user believes a consultant received
something they never did.

### Phase 8a — Excel work-order import (2026-08-21)

**ExcelJS, not SheetJS.** SPEC §8.3 allows either. The `xlsx` package on npm is
stuck at 0.18.5 with open advisories because SheetJS moved distribution to their
own CDN; ExcelJS is current on the registry, reads both `.xlsx` and `.csv`, and
writes the template and reject files too.

**Grouping is per consultant, not per adjacent row.** A `Line No.` of 1 opens
that consultant's work order and 2, 3 … attach to it, with each consultant's
open group tracked separately — so a sheet that interleaves people still groups
correctly. A continuation with nothing to continue is a row error, a repeated
line number is a row error, and a gap is a warning that renumbers.

**A group that nets to zero or less is refused.** Deductions exceeding the work
are not a payable; that is money the consultant owes back, which is a
receivable. The error names the consultant and the amount.

**A negative line on an income-statement account gets a notice, not an error.**
Coding `Cash Advances` to `Consultant Fees` is legitimate and reduces reported
expense; coding it to an advances account clears the advance instead. The
importer does what the sheet says and says what it did.

**Dates are read in the format the user picks, never guessed.** `8/9/2026` is
ambiguous, so the upload screen asks. Real dates and Excel serials are read
directly. An unreadable date is an error rather than a silent default to today.

**A stated Amount is checked, not trusted.** More than a cent away from
quantity × rate and the row is rejected — a mismatch means the sheet disagrees
with itself, and picking a side silently would be worse than stopping.

**Re-validation happens at commit.** The staged rows are re-checked against the
current database rather than trusting what was computed at upload: a consultant
may have been created, or a mapping chosen, between the two steps.

**Undo exists but is narrow.** A whole batch can be removed while every work
order it made is still an untouched draft. Once one is approved or emailed,
undo refuses and points at handling those individually — deleting a posted
document is never the answer.

### Phase 8b — bulk work-order send (2026-08-21)

**Excluded consultants are recorded on the batch, not filtered out of it.** A
consultant with no address or marked not-to-be-emailed becomes a `SKIPPED` item
carrying the reason, so the results screen can say who got nothing and why. The
selection list greys them out for the same reason: silence is the failure mode
the user asked to avoid.

**Retry is keyed on the item, not the batch.** `EmailBatchItem` holds each
message's own state, so "retry failed only" re-queues exactly the failures.
Processing a batch twice is a no-op for anything already sent — verified by a
test that calls `processBatch` twice and asserts one log row.

**The email log keeps every attempt, so counts differ on purpose.** A batch of
three where one fails and is retried leaves four log rows and three sends. The
log is the record of what was attempted; the batch is the record of what got
through.

**Labels are derived from the documents inside `composeMessage`.** They were
originally passed in by the caller, and the send path passed none — so the
preview read "Work order WO1001" and the message that actually went out read
"Work order from …". Caught by sending a real batch rather than by the test,
which only checked for unresolved `{{`; the test now asserts the number is
present in the sent subject and body.

**Attachment size is checked before Gmail sees it.** One consultant with many
documents can exceed the 25 MB limit; that message fails with a clear reason
naming the size, rather than a rejection from Google.

## Gmail deployment shape — 2026-08-21

Answered by the user so the setup guide could be exact rather than branching:

| Question                     | Answer                                                  | What it settles                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace or personal Gmail? | `bookkeepingpoint.com` is a **Google Workspace domain** | The consent screen is **Internal**: no verification review, no test-user list, and no seven-day refresh-token expiry. Only accounts in that domain can connect a mailbox |
| Where will it run?           | **Localhost for now**                                   | One redirect URI to register: `http://localhost:3000/api/email/google/callback`. The deployed one is added to the same client later                                      |

**The redirect URI is derived from the request, not from `NODE_ENV`.** Writing
the guide surfaced a real bug rather than a documentation gap: the authorize
call chose the scheme from `NODE_ENV` while the callback used `request.url`.
A production build over plain HTTP would ask for `https://localhost:3000/…`,
and a deployment behind a TLS proxy would have the token exchange disagree with
the authorize call. Both now use `requestOrigin`, which reads the forwarded
headers and falls back to HTTPS unless the host is loopback. Google compares
this string exactly, so one derivation is the only safe number of derivations.

**`npm run email:check` exists because the failure was invisible.** Configuration
lives across `.env` and the database (a connected mailbox is per company), so
"why did nothing send" had no single place to look. The script reports both, and
given an address sends through `sendEmail` — the same path the app uses, not a
parallel one that could pass while the app fails.

## Phase 9 — dashboard and polish (2026-08-21)

**Dashboard tiles are section-gated in the data layer, and absent rather than
zero.** A tile a user may not see returns `null`, and the page renders what it
is handed. A zero is a claim about the business: telling a vendors-only
bookkeeper that receivables are nil would be a false one, and telling them
nothing is the honest answer. The payables tile names which side it covers when
only one kind is visible, so a partial figure is not read as the whole.

**Every dashboard figure comes from the library its own report uses.** Reusing
`arAging`, `apAging` and `balancesByAccount` means a tile that disagrees with
its report is one bug in one place, not two implementations drifting apart. The
monthly trend is the exception — one grouped SQL scan instead of six
`balancesByAccount` calls, because it runs on every page load — and a test
cross-checks it against the P&L for the same months.

**No unmatched-bank-lines tile.** The spec lists one, but it counts rows from
the CSV bank import (§8.5), which is deferred. "0 unmatched" would read as
reconciled books rather than as a missing feature, so the tile waits for the
import.

**The full data export is owner-only, stricter than the Settings section around
it.** The archive crosses every section boundary in one file. Section access is
a wall, not a speed bump, so a vendors-only bookkeeper must not be able to pull
a customer record out of a zip. The refusal names that reason rather than
telling the reader to request a grant that would not help — `no-access` now
takes an explicit reason for cases where naming a section misdirects.

**`journal-lines.csv` is declared authoritative inside the export.** Every other
file in the archive is a document view over the ledger, and the README says so,
so a reader who trusts nothing else can add up the journal.

**Touch targets grow only under `pointer: coarse`.** 44px is right for a thumb
and wrong for a bookkeeper doing data entry all day. One media query on the
shared primitives rather than a phone-specific variant of each control.

**Playwright earns its place by testing what Vitest cannot.** The spec asks for
it (§13) and it had not been added. It covers exactly the questions a browser
answers: does the keystroke land where the typist expects, does the page fit a
phone. Everything provable without a browser stays in Vitest.

### Bugs this phase surfaced

Worth recording because of how they were found, not what they were:

- **The Tab-adds-a-row shortcut never worked.** Both editors appended the row
  after the browser had moved focus, so the caret landed on the delete button.
  It had been in the code, and in the spec, since Phase 3 — and no test could
  have caught it without a real browser.
- **Five pages threw on every render.** `const fail = (msg) => redirect(...)`
  next to a server action is captured by that action, and a captured function
  cannot be serialised. Each page still answered 200 and the error only reached
  the server log, which is exactly why it survived five screens. Found because
  the Playwright output surfaced the log.
- **"Ábigail & Co" exported as `bigail-co`.** The slug stripped the accented
  letter instead of folding it, because `[^a-z0-9]` does not match `á`. Caught
  by giving the test fixture a name with an accent in it.
- **Ten screens scrolled sideways on a phone**, all from bare tables with no
  scroll container, plus a Card that would not shrink below its widest child.

## One bill payments register, and aging that means what it says — 2026-08-21

**Paying a consultant and paying a regular vendor are one screen, scoped by
vendor kind.** The user's framing, and the right one: the act is identical, so
what varies is who may see which rows. A membership holding one section is
pinned to that kind whatever the URL says; only a membership holding both gets
a filter. This is the same rule the A/P aging report already followed.

**The register records as well as lists.** One bank transfer usually settles
several documents, so the screen shows everything a payee is owed on — work
orders and bills together — and pays them in one action. The service already
supported multiple applications; nothing had used it.

**A payment could settle another vendor's document.** `loadDocument` scoped an
application by company but never by vendor. The consequences were worse than
they looked: the document went to PAID, and the A/P debit took the *payer* as
its party while the original credit kept the real creditor — so the control
account still netted to zero and the aging total still tied, while per vendor
the ledger was wrong in both directions. It was also a section hole, since a
vendors-only user could have settled a consultant's work order by naming its
id. Applications must now belong to the vendor being paid.

**A/P aging compares per vendor, not only in total.** Two equal and opposite
errors cancel in a total, which is exactly how the above stayed invisible.
Comparing each party's ledger balance against their open documents is what
surfaces it, and the report names the vendors that disagree. The check paid for
itself immediately by catching a seed that post-dated a payment nine days into
the future.

**Aging is now genuinely as at its date.** Both reports read each document's
*current* balance, so "A/P as at 31 July" answered "what is open today" — a
document settled in August looked settled in July, and any report for a closed
period disagreed with the ledger for that period. Balances are now built from
the applications that had actually landed by the date.

Two details decide correctness, and both are accounting dates rather than
wall-clock ones. `reversedAt` and `voidedAt` record when someone clicked; the
reversing entry carries the date the books use. Taking the timestamps would
misfile anything reversed in one period for another — precisely the case a
historical aging exists to show. Status cannot be the filter either: a PAID
invoice was still owed before its payment, and a voided one before its void.

The assertion that matters is the tie-out to the control account *at the same
past date*, which is what an accountant does at year end. Six tests cover it,
and all six fail against the previous implementation.

## Recurring invoices — 2026-08-21

**Drafts by default, sending opt-in per template.** The spec asks for this and
it is right: a wrong draft is a nuisance, while an invoice that posts revenue
*and* reaches the customer with nobody having read it is a different kind of
mistake. The screen says as much where the choice is made.

**Idempotency is a unique constraint, not a check.** `(templateId,
scheduledDate)` is claimed as the first act of the transaction that creates the
invoice, so two overlapping runs cannot both pass a "has this run?" test and
both write. A test runs three generations concurrently and asserts one invoice;
the check-then-write version of this passes sequentially and fails there.

**Catch-up generates one invoice per missed period, not one lump.** A template
that has not run since June owes June, July and August separately, because each
of those periods happened. Capped, so a misconfigured start date cannot
generate hundreds.

**The schedule is anchored differently by cadence.** Monthly and longer are
anchored to a day of the month and clamped into short months — "the 31st" is
28 February and then *31 March*, not 28 every month thereafter. Weekly and
fortnightly are anchored to the start date, so a fortnightly schedule keeps its
own two-week rhythm rather than sliding toward month boundaries.

**"Run now" catches up; it does not pull the future forward.** Found by
clicking it twice in a browser: the first run advances `nextRunDate`, so the
second was generating *next month* on the 21st. It now refuses anything not yet
due and says when the next one falls.

**The job is hourly, not daily.** "06:00" means 06:00 in each company's own
operating zone, and those do not share an hour. The job wakes hourly, decides
per company whether it is past six there, and relies on idempotency to make the
repetition free.

**Drafts now carry their totals.** Generated drafts read `0.00` on the invoice
list until issued, because totals were only computed on issue — a month of
retainer drafts would have been a column of zeroes. Fixed for the manual
draft path too, which had the same wart.

## Bank import, and what volume actually broke — 2026-08-21

**The three match outcomes are one enum-like decision, and the flag that
matters is "did this match cause the entry".** A line that *found* an existing
entry and a line that *wrote* one both end up pointing at exactly one entry;
only the second has anything to undo. Getting that wrong once — I marked a
settled line as having created nothing — would have let unmatching orphan a
payment it had just created.

**Dedupe is a hash of (bank account, date, amount, description).** Not the file
and not the row position: banks re-issue statements with different orders and
names, and the overlap that matters is with the *last* statement.

**Debit is negative.** Statements print money out unsigned in a debit column;
taking it as written flips every payment into a receipt.

### What six years of data actually broke

Measured rather than guessed, on 10,084 invoices, 7,563 work orders, 17,661
journal entries and 25,920 bank lines:

| Screen | Before | After |
|---|---|---|
| A/R aging | 13.2s, 4.3 MB | 0.28s, 55 KB |
| A/P aging | 9.5s, 3.2 MB | 0.30s, 59 KB |
| Invoices | 0.9s, capped at 200 silently | 0.49s, paged, states the total |
| Bank matching | 1.4s, capped at 200 | 0.91s, paged |

Two separate faults, and the first fix alone changed nothing:

**The aging reports loaded every document ever issued.** That is what "still
open on this date" needs, and hydrating ten thousand invoices with their
payments is the cost. Now one grouped query per side returns only the documents
actually open, with the three date rules — payment dated on or before, reversal
dated after, void dated after — expressed in SQL. The dashboard, which uses the
same function, went from 1.7s to 0.37s.

**The pages then rendered every one of them.** 4.3 MB of HTML with ten thousand
invoice links crammed into five table cells. The aging report's job is the
buckets; naming five documents per party with a link to the rest is both faster
and more readable. That was the fix that moved the number.

**Silent truncation is worse than slowness on a financial screen.** Every list
took the first 100–200 rows and said nothing, so the figures on the page were
true and the impression they gave was false. Lists now state their total — "1–100
of 10,084 invoices" — and page through it.

## The books start empty — 2026-08-21

The original answer to "existing data" was to migrate spreadsheet history, and
§4.4 was written around it: open items as real documents, closed periods as
summarised entries, opening balances underneath. Asked again with the app
finished, the user confirmed there is **no history to bring in**.

So §4.4 is not built. It stays in the spec as the design to follow if history
ever turns up, clearly marked as unimplemented rather than quietly deleted — a
spec that silently loses a section is worse than one that says what happened to
it. Acceptance criterion 16 is retired rather than left failing: it describes
work that is not needed, and carrying it as "unmet" would misreport the state
of the app.

Starting a company is what already exists — a chosen start date and opening
balances through the single `OPENING_BALANCE` entry (§4.3), balancing to
Opening Balance Equity.

## There was no way in — 2026-08-21

The user deployed to Vercel and got Auth.js's *"There was a problem with the
server configuration"* from the credentials callback. That error is generic: it
means `AUTH_SECRET` is unset, or `authorize()` threw — and `authorize()` calls
Prisma, so an unset, unreachable or unmigrated `DATABASE_URL` produces the same
message. Vercel reads neither your `.env` nor your intentions, and provisions no
database.

Chasing that down surfaced a worse problem. **A fresh deployment had no way to
create its first user.** The only paths in were `npm run seed` — the development
fixture, with two demo companies and a shared password — and an invitation,
which requires an owner to already exist. The app was, on an empty database,
unusable by design and nobody had noticed because development always started
from the seed.

`npm run bootstrap` is the missing piece: one organization, one owner, one empty
company with the default chart of accounts, and nothing else. It refuses to run
if any user exists, so it cannot quietly add a second owner to live books. The
password is prompted with echo suppressed rather than read from an environment
variable, because an env var survives in shell history, in `docker inspect`, and
in whatever the process manager logs. Every answer *can* come from the
environment for unattended installs, but that is the fallback, not the path.

`setupCompletedAt` is deliberately left null, so the first sign-in lands on the
setup wizard. The base-currency decision is permanent, and it should be made on
the screen that says so, not guessed by a shell script.

**The single-VPS story got a production compose file of its own**
(`docker-compose.prod.yml`), separate from the development one rather than an
overlay on it, because the differences are the kind you want to read in one
place: Postgres is not published to the host, no secret has a default, Caddy
terminates TLS, and `SCHEDULER_ENABLED` defaults to true. That last one was a
live bug — the README said recurring invoices do not generate without it and the
compose file did not pass it at all, so a by-the-book deployment would have
silently never generated one.

Vercel is documented as possible but not chosen, with the four things that break
named — local disk storage, the in-process scheduler, Prisma connection counts,
and in-memory login rate limiting. All four are consequences of the app assuming
one long-lived process, which is the right assumption for the size of business
this is for.

## Vercel is a supported target now — 2026-08-21

The user asked for Vercel specifically, having seen the case for a VPS. Four
things assumed a server that stays alive between requests, and each is now
handled rather than warned about.

**The scheduler had never run anywhere.** `startScheduler()` was written in
Phase 7 and called from nothing — no `instrumentation.ts`, no import, nothing.
Recurring invoices and the stale-shift auto-close have therefore never fired on
their own in any deployment, VPS included. That is now two mechanisms over one
job list: `instrumentation.ts` starts the timers where a process persists, and
`/api/cron` runs the same `JOBS` array when something outside knocks. The route
needed adding to the middleware's public prefixes — a scheduler arrives with no
session by definition — and authenticates with `CRON_SECRET` compared through a
SHA-256 digest so the check is constant-time whatever the lengths. The secret is
deliberately not accepted in the query string: URLs end up in access logs,
browser history and referrer headers.

Every job was already idempotent, which is what makes one shared schedule
workable — a late call delays work rather than losing it. Worth knowing: Vercel's
Hobby plan runs cron once a day, which is fine for recurring invoices and not
fine for closing a forgotten shift, so the README names the external-pinger
alternative rather than pretending hourly is what you get.

**Rate limiting moved into Postgres.** In memory it was correct for one node and
close to meaningless on serverless, where every cold start hands the caller a
fresh allowance. It is now one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`
so that concurrent attempts cannot each read the same count and each conclude
they are under the limit — there is a test that fires ten at once against a
limit of five and expects exactly five through. The interface gained an `await`
and nothing else.

**Local disk storage is now refused on serverless rather than tolerated.** The
tempting workaround is `/tmp`, and it is the worst option available: every write
succeeds, and the receipts and imported bank statements are gone by the next
request with no error anywhere. A deployment that will not start is a much
smaller problem than books missing their source documents, so `storage()` throws
when `VERCEL` or `AWS_LAMBDA_FUNCTION_NAME` is set and the driver is `local`.

**Prisma needed two connection strings.** `DATABASE_URL` points at a pooler
there; migrations need a session the pooler will not hold, so `directUrl` takes
`DIRECT_DATABASE_URL`. Prisma treats a declared `directUrl` with a missing
variable as a schema error rather than falling back, so it must always be set —
on a VPS, to the same value. That bit the test harness first: `loadTestEnv()`
overrode `DATABASE_URL` only, which would have pointed `prisma migrate` at the
*development* database during a test run.

The single-VPS path stays the recommended one and is unchanged in substance. It
is one service instead of three, and the backup is a file you own rather than
whatever a free tier happens to retain.

## Three services, and what they cost — 2026-08-21

The user settled on Supabase, GitHub and Vercel, and asked what could not run on
those alone. The answer turned out to be: nothing, but four limits are real and
two of them needed building rather than documenting.

**Supabase covers both halves of what Vercel lacks.** Postgres with a transaction
pooler and a direct connection, and Storage behind an S3-compatible endpoint.
The storage adapter only ever issues PutObject, GetObject, HeadObject,
DeleteObject and ListObjectsV2, all of which that endpoint serves, so no adapter
work was needed — the driver switch is four environment variables.

**The upload limit was a promise the app could not keep.** `MAX_IMPORT_BYTES` was
10 MB, and Vercel rejects a request body over 4.5 MB before any application code
runs. A user picking an 8 MB bank statement would have waited and then been shown
a platform error rather than ours. It is now a function of the environment, and
the hints and messages read from the same place, so the number on the screen is
the number that applies.

**GitHub Actions is the scheduler, not Vercel Cron.** Hobby runs cron once a day,
which is fine for a recurring invoice and not for closing a forgotten shift. The
workflow runs hourly and doubles as the keep-alive that stops a free Supabase
project pausing after a week. Hourly rather than every fifteen minutes for a
mundane reason: Actions bills each run rounded up to a whole minute, so quarter-
hourly is about 2,900 minutes a month against a 2,000-minute free tier. That is
the sort of limit that is discovered in the second month, so it is written down.

**Nothing was backing up the books.** Supabase's free plan takes no downloadable
automated backup, so a nightly workflow dumps the direct connection, proves the
archive reads back with `pg_restore --list`, and keeps thirty days in a separate
bucket. It refuses to upload a dump under 20 KB — a half-connected run must not
quietly replace a good backup with an empty one. Writing the retention step
surfaced its own bug: `grep` exits non-zero on no matches, so with `pipefail` the
first ever run would have failed for having nothing to tidy.

The remaining limits are stated rather than worked around: downloads share the
4.5 MB ceiling, so a full export of several years of books would fail and should
be taken from a restored local copy; Actions schedules are best-effort and run
late under load; and emailing invoices still needs a Google Cloud OAuth client,
which is a fourth thing to configure even when it is not a fourth service.

## Both connection strings come from the pooler — 2026-08-21

The obvious reading of "pooled for requests, direct for migrations" sends you to
Supabase's **Direct connection** for `DIRECT_DATABASE_URL`, and it would have
broken the nightly backup on its first run. Supabase serves that host over IPv6
only unless you buy the IPv4 add-on, and GitHub Actions runners have no IPv6.

The **session pooler** (port 5432) is the right answer for both jobs that need a
held session — migrations and `pg_dump`. It is reachable over IPv4 and, unlike
the transaction pooler on 6543, holds the session the migration engine's advisory
locks depend on. So both strings come from the same pooler host and differ only
in port.

The backup workflow now rejects a `SUPABASE_DB_URL` on port 6543 up front, with
the reason, rather than letting it surface as a confusing `pg_dump` failure at
two in the morning.

## Vercel sets no Host header — 2026-08-21

An invitation issued from the live deployment produced a link to
`localhost:3000`. The users page was building the URL from
`headers().get("host")` with the scheme guessed from `NODE_ENV`, rather than
from `requestOrigin()` — the helper written for exactly this and already used by
both Gmail OAuth paths.

The mechanism is worth recording because it is not the obvious one: Vercel does
not set a plain `Host` header at all, only `x-forwarded-host`. So the lookup did
not return the wrong value, it returned nothing, and fell through to the
`"localhost:3000"` literal sitting behind it. A duplicated implementation and a
silent default hid it until someone clicked a real invitation.

Two changes. The page now uses the helper. And the helper's own last resort is
no longer localhost: it tries `AUTH_URL`, then `VERCEL_URL`, before that
literal. A host answering on neither header is unusual, but guessing localhost
there yields a link that is confidently wrong rather than obviously broken, and
these links are single-use and expire in seven days — a bad one wastes the
invitation, not just a click.

The general lesson, which the OAuth work in Phase 8 already taught once: the
origin a browser used is knowable from the request, and every attempt to infer
it from `NODE_ENV` or a bare `Host` has been wrong somewhere.

## "Wrong email or password" was hiding two other things — 2026-08-21

Sign-in on the deployed app reported a wrong password for an email the user knew
was right. The login page caught every failure and redirected to `?error=1`,
which rendered one fixed sentence. Three quite different situations arrived
there: authorize() returning null (a genuine mismatch), the rate limiter
throwing after ten attempts in fifteen minutes, and anything else throwing —
including the database being unreachable.

Both of the hidden ones are actively harmful as "wrong password". Told their
password is wrong, a throttled person tries again, and each attempt extends the
lockout they are already in. An outage looks like a typo, so nobody reports it
and it is diagnosed as user error.

Distinguishing them leaks nothing. The login limiter is keyed and counted
*before* the user lookup, so hitting it says nothing about whether the address
exists; an outage is not about the account at all. Which password was wrong
still goes unsaid.

`RateLimitError` carries the retry window, `loginErrorCode()` walks Auth.js's
wrapping to classify what happened, and the three messages live in one map.
Auth.js nests the original error at `cause.err` — read out of
`@auth/core/errors.js` rather than guessed, since its own classes cannot be
imported into the test environment.

The password-reset screen had the same shape of problem: a throttled request
redirected to `?sent=1`, indistinguishable from a real one, leaving someone
waiting for a link that was never created. That limiter is per IP rather than
per address, so saying so reveals nothing either.

All three paths were checked against a running production build: a wrong
password, an eleventh attempt, and a server pointed at a port with nothing on it.

## A total on the bill payment form — 2026-08-22

The payment *is* the sum of the amounts applied: the server does not accept an
amount typed separately, it adds up the lines. So the one figure that matters —
what will leave the bank — was the only one not on the screen. Now it is, live
as you type, with a count of how many documents are included.

The total has to agree exactly with what gets recorded, or it is worse than
nothing. Rather than reimplement the parsing rules in the browser, the text
handling moved out of `parseMoney` into `money-text.ts`, which has no Decimal or
Prisma dependency: the server wraps its output in a Decimal, the browser sums it
in whole cents. One set of rules, and a test that holds the two to the same
table of inputs.

Cents rather than floats, for the obvious reason: 0.1 + 0.2 is not 0.3, and a
payment total off by a hundredth is a wrong number shown to someone approving
money. Text with more than two decimals is treated as unreadable rather than
rounded — rounding it would show a total that quietly differs from the posting.

Fixing this surfaced a layout bug in the same rows. `Input` bakes in `w-full`,
and the page passed `w-28` alongside it; two width utilities fighting over
source order, with `w-full` winning. The amount box took the whole row and
squeezed the label into one word per line — visible in the screenshot that
prompted the request. The row is now a grid with an explicit column for the
amount, which does not depend on which utility happens to sort later.

## The posting was not too big, the database was too far — 2026-08-22

Recording a bill payment failed on the deployment while succeeding locally
against three different databases. The first hypothesis here was the pooler:
every write runs inside a Prisma interactive transaction, and a transaction-mode
pooler does not hold one server connection for the life of one, so it fit. It
was wrong, and the runtime log said so in one line:

```
P2028  Transaction already closed ... timeout was 5000 ms, however 5153 ms passed
```

Prisma's interactive-transaction default is 5 seconds, which assumes the
database is nearby. The functions were running in Cleveland and the database is
in Singapore. A posting makes a couple of dozen queries inside one transaction,
each a separate round trip, so most of those five seconds were spent on the
network rather than on work. It failed by 153 milliseconds.

Two changes, and only the second is the actual fix. The ceiling moved to 20
seconds (with the app segment's `maxDuration` at 60, so the transaction times
out and rolls back cleanly rather than the platform killing the function
mid-write). And the region: functions belong in the database's region, which
takes the same posting from about five seconds to under one.

The lesson is about diagnosis rather than latency. Three local reproductions all
passed, which was good evidence that the code was fine and no evidence at all
about what was actually wrong; the elimination could have continued for a long
time. What ended it was the error digest on the failure screen, added an hour
earlier for exactly this, and one look at the server log. Reach for the log
sooner than feels necessary.

The pooler advice stands regardless — session mode on 5432 with
`connection_limit=1` is right for an app whose every write is an interactive
transaction — but it was not what broke this.

## A total on the bill payment form — 2026-08-22

The payment *is* the sum of the amounts applied: the server does not accept an
amount typed separately, it adds up the lines. So the one figure that matters —
what will leave the bank — was the only one not on the screen. Now it is, live
as you type, with a count of how many documents are included.

The total has to agree exactly with what gets recorded, or it is worse than
nothing. Rather than reimplement the parsing rules in the browser, the text
handling moved out of `parseMoney` into `money-text.ts`, which has no Decimal or
Prisma dependency: the server wraps its output in a Decimal, the browser sums it
in whole cents. One set of rules, and a test that holds the two to the same
table of inputs.

Cents rather than floats, for the obvious reason: 0.1 + 0.2 is not 0.3, and a
payment total off by a hundredth is a wrong number shown to someone approving
money. Text with more than two decimals is treated as unreadable rather than
rounded — rounding it would show a total that quietly differs from the posting.

Fixing this surfaced a layout bug in the same rows. `Input` bakes in `w-full`,
and the page passed `w-28` alongside it; two width utilities fighting over
source order, with `w-full` winning. The amount box took the whole row and
squeezed the label into one word per line — visible in the screenshot that
prompted the request. The row is now a grid with an explicit column for the
amount, which does not depend on which utility happens to sort later.

## Session pooling, not transaction pooling — 2026-08-22

Recording a bill payment on the deployment failed with the app's catch-all error
page while the same action succeeded locally, against both a seeded database and
one created by the SQL bootstrap. What differs is the connection.

Every write path in this app runs inside a Prisma *interactive* transaction —
`postJournalEntry` and the twelve modules that call it. A transaction-mode
pooler does not hold one server connection for the life of a transaction, which
is exactly what an interactive transaction requires. Reads are unaffected, so
the app looks healthy until something posts, and then fails intermittently
depending on whether the pooler happened to keep the connection.

The earlier advice here — transaction pooler on 6543 for `DATABASE_URL` — is the
right default for a typical Next.js app and the wrong one for a double-entry
ledger, where every meaningful action is a transaction. Both variables now use
the session pooler on 5432, with `connection_limit=1` on the app's so that a
burst of serverless instances does not exhaust the database.

The error page was making this harder to diagnose than it needed to be. It
offered "ask an owner for access" for every error that reached it, which sends
people to check their permissions when the cause is a database. It now says
plainly that nothing was saved and that this is a fault in the app, and prints
the Next.js error digest so a report can be matched to the stack trace in the
server log.

## Transaction pooling, and a lockout caused by getting that wrong — 2026-08-22

Diagnosing the P2028 timeout, the first theory here was that Prisma interactive
transactions cannot run through a transaction-mode pooler, and `DATABASE_URL`
was moved to the session pooler on that basis. Both halves were wrong, and the
second half took the deployment down.

The reasoning was wrong: a transaction is exactly the unit a transaction-mode
pooler pins a server connection for, so `BEGIN…COMMIT` is held throughout.
Interactive transactions are fine there. What such a pooler will not hold is a
session *between* transactions — which is why prepared statements need
`pgbouncer=true`, and why migrations use the session pooler.

The consequence was worse than the theory. Supabase's session mode allows 15
clients on the free tier, and Prisma opens `(cpus × 2) + 1` per instance by
default. A few serverless instances exhausted it, and because the login rate
limiter is a database query, `EMAXCONNSESSION` locked everyone out of the app
entirely — not just writes.

The settled configuration: transaction pooler on 6543 with
`pgbouncer=true&connection_limit=1` for the app, session pooler on 5432 for
migrations. `connection_limit=1` is not optional on serverless; it is what keeps
instance count from multiplying into connection count.

Two things worth keeping from this. The actual bug was the 5-second transaction
timeout, found in one line of the runtime log after three local reproductions
had proved only that the code was fine — the log should have come first. And a
config change made on an unverified theory reached production before the theory
was tested; the theory was cheap to check and the outage was not.

## The navigation is grouped — 2026-08-22

Thirty links wrapped across three rows is not navigation, it is a list, and it
was the weakest thing in the app to look at. The grouping is the customer's own
and follows how the work is organised rather than how the routes are: Customers,
Consultants, Vendors, Banking, Reporting, Other, with Dashboard staying a plain
link because it has nothing under it.

The rule while regrouping was that nothing may become visible or invisible as a
side effect. Every item kept exactly the section check it had in the flat row,
which is why Bill payments and A/P Aging sit under Vendors but are gated on
CONSULTANTS *or* VENDORS — a consultant's work order and a supplier's bill are
settled the same way (SPEC §6). Empty groups are dropped, so a bookkeeper with
one section gets two menus rather than seven, five of which open onto nothing.

Two details worth keeping. The open menu is stored with the path it was opened
on and closed by derivation, not by an effect on pathname — an effect fires
after the new page has painted, so the menu visibly hangs over the page you just
asked for. And the current-page match takes the longest matching href, so
`/invoices/recurring` marks Recurring rather than Invoices; both are prefixes of
the path and only one of them is the page.

The mobile end-to-end test changed with it. It asserted a *visible* Invoices
link, which a closed menu breaks; it now asserts the link is hidden at rest,
reachable in one tap, and closed again after navigating. Reachable was always
the requirement — visible-at-rest was the old shape's way of meeting it.

## Blue, grey and white — and the product has a name — 2026-08-22

The scheme is defined once, as `brand` in globals.css, rather than spread across
the sixty files that use a colour. Everything interactive takes it — the primary
button, focus rings, links, the current page in the navigation — while structure
stays slate, a grey that leans blue and so sits with the accent rather than
against it, on white.

**Red, amber and green are deliberately untouched.** On these screens they are
not decoration: red is overdue and negative, amber is a warning that needs
acting on, green is money coming in. A palette that recoloured them would be
taking meaning out of the figures to match a swatch. If the three-colour rule is
meant strictly, that is a decision to make knowingly.

One thing the recolouring fixed by accident: every link in the app is a bare
`underline`, inheriting body colour, so links read as emphasis rather than as
somewhere to go. They are brand-coloured now, from one rule, without touching
fifty-one call sites.

**The product name moved into `lib/brand.ts`.** It was a literal in forty-five
page titles and four headings, so renaming it to GAMIBOOK by hand would have
been a find-and-replace that drifts the first time one is missed. `pageTitle()`
builds the tab title so the separator and word order stay consistent too. This
is the *product* name and not the company's — the company name lives on the
Company record and is what a customer sees on an invoice.

Worth recording because it nearly shipped broken: the script that added the
import inserted it after "the last line starting with `import `", which lands in
the middle of a multi-line import and produces a syntax error. Typecheck caught
it in one file; the repair inserts after the directive prologue instead, which
is always valid. A codemod needs the same suspicion as the code it edits.

## A misconfiguration should say which setting — 2026-08-22

Emailing a work order failed with the app's generic error page, and downloading
the same work order's PDF returned a bare HTTP 500. Both go through
`cachedPdf`, which renders the document and files it in storage; storage was
never configured on the deployment, so `storage()` threw — exactly as designed,
since a serverless filesystem would accept a receipt and lose it.

The guard was right and the reporting was wrong. The message named the setting
and how to fix it, and it went only to the server log. Diagnosing it took a
video, a log hunt and a round of elimination for something the app knew the
instant it happened.

Configuration failures are now `ConfigurationError`, which is a different
audience from the other errors in that file: not a person doing something they
may not, but an operator who has to change a setting. Nothing in the message is
secret — it names `STORAGE_DRIVER` and the variables to set — so the download
route answers 503 with it as plain text, and the two email actions report it on
the page they came from.

Worth noticing: the failure was in the *attachment*, not the email. Dry run
short-circuits before any network call, so Gmail was never involved, and the
one thing the screen said with confidence — that this was about emailing — was
the one thing it had wrong.

## Deviations from the spec

None yet. Anything built differently from SPEC.md gets a dated entry here
explaining what and why.

## A storage failure names the settings to check

The download route already turned a `ConfigurationError` into a 503 with the
message. That only covered one case: `STORAGE_DRIVER=local` on a serverless
host. A deployment with `STORAGE_DRIVER=s3` and a wrong bucket, endpoint or key
pair got past the factory and failed inside the driver, which is a bare 500
again — the same dead end, one step later.

`withStorage()` wraps every storage call in the PDF path and the two upload
screens and re-labels a driver failure as `StorageUnavailableError`, a
`ConfigurationError` carrying what the driver said. The existing catch sites
pick it up unchanged, so the operator reads "File storage rejected the upload …
The storage service said: The specified bucket does not exist" instead of
opening the runtime log.

The logo upload and the bank-statement upload had no handling at all and would
have hit the same wall on this deployment; both now report it on the screen.

## Same-day delete for a payment entered by mistake

> **Superseded** — the 24-hour window and the author rule were both removed
> later; see *The close is the only clock on delete*. The rest of this entry
> still holds.

SPEC §4.2 rule 3 makes posted entries immutable, and reversal is how a mistake
is corrected. That is right for a mistake found later and wrong for one found a
minute after it was typed: a vendor's history then carries two cancelling lines
recording nothing but a typo, and the person who made it cannot see what they
actually paid without reading past their own noise.

So there is now exactly one exception, and it is narrow. A bill payment can be
deleted outright — payment, applications and journal entry, with the documents
it settled reopened — only when all of this holds:

- it has not been reversed, and has exactly one posting;
- the posting is under 24 hours old;
- the person deleting it is the person who recorded it;
- no bank line is matched to it;
- its date is after `booksClosedThrough`.

Otherwise the refusal names the rule and points at reversal. `whyNotDeletable`
holds those rules; the list calls it to decide whether to offer the button and
the action calls it again against the row as it stands, so the two cannot
disagree — and the second call is the one that decides.

**24 hours, not "today".** A calendar day has a boundary, and for a user eight
hours off UTC that boundary lands mid-morning: record a payment at 8:05 and it
is already undeletable. A rolling window has no cliff to be caught by.

**The trigger still refuses everything else.** `journal_entry_immutable` now
allows a delete when a transaction-local setting holds that entry's own id —
scoped to one id rather than a boolean, so even inside the transaction that
opened it nothing else can go. `set_config(..., true)` is transaction-local, so
it cannot leak to the next transaction on a pooled connection. Every rule about
*whether* a delete is allowed lives in the application, which can say why it
refused; the trigger is the backstop that keeps other code paths honest.

**What is genuinely lost.** Nothing afterwards shows the payment existed except
the audit row, which carries the payment, its applications and every journal
line verbatim, and the gap it leaves in the journal numbering — the number is
consumed and never reissued. A missing entry number is the thread an auditor
pulls, and that is the point. Deleting takes a second screen naming what will
go, because a single click next to Reverse is not enough for something nothing
brings back.

## Customers, vendors and consultants are editable

The three party screens could add and list, and customers could be deactivated;
nothing could be changed. A typo in a name, a moved office, a renegotiated Net
30 all meant adding a second record and living with two.

Editing master data is safe in a way editing a posting is not, and the reason is
worth writing down: a customer's currency, terms and default account are the
defaults the *next* document picks up. An invoice already issued carries its own
currency, rate and due date, copied at the time; changing the customer does not
reach back into it. So this needs no reversal machinery and no period check —
it is not accounting data.

One form does both add and edit on each screen, switched by `?edit=<id>`. The
form carries a React `key` of the row id, so moving from one row to another
remounts it rather than leaving the previous row's values in the fields.

`updateCustomer` and `updateVendor` live in `src/lib/parties.ts` rather than in
the pages, because the three screens share the rules and the audit shape. The
audit row records a before/after diff of the fields that actually moved: a row
saying only "updated" answers nothing anyone would ask it.

**Absent fields must not blank stored values.** The regular-vendor form has no
field for `ccEmails`, `externalRef`, `defaultRate` or `sendEmails` — those
belong to consultants. An empty `formData.get()` for a field the form never
rendered reads the same as a cleared one, so `updateVendor` writes them only
when the kind is CONSULTANT. There is a test for exactly this.

Vendors gained an `address`, which only customers had. A remittance address had
been living in the notes field or nowhere.

## Every transaction can be edited

Nothing in the app could be edited — not an issued invoice, not a draft one.
`SPEC.md:494` had specified "Only a `DRAFT` invoice can be freely edited" and
that freedom had never been built, so a typo in a line meant voiding a document
and raising it again under a new number.

Two behaviours, decided by whether the document has posted:

- **Not posted** (draft invoice, draft work order, draft or confirmed sales
  order) — changed outright. A draft is not an accounting record; nothing is
  reversed because nothing was written.
- **Posted** (issued invoice, approved work order, any expense, either kind of
  payment) — `amendPosting` reverses the standing entry and writes the
  corrected one, per SPEC §4.2 rule 3. The document keeps its number: the
  invoice the customer received is still that invoice, now saying something
  else.

**The reversal is dated to the original entry, not to today.** Correcting a
15 August invoice on 22 August with a reversal dated the 22nd leaves August
overstated and September understated until someone notices. Dating it back to
the 15th makes the correction vanish from both months, which is what "this was
always wrong" means. The cost is that a correction can land in a closed period
— which is not a hole, because both postings go through `postJournalEntry` and
rule 4 rejects that for everyone but an OWNER.

**Editing stops where money has moved against the document.** Payments applied
blocks editing an invoice, work order or bill (SPEC §7.1 requires this); a
matched bank line blocks editing a payment, because the statement says that
amount cleared on that day. Both refusals name the thing to undo first.

**One arithmetic per document, not two.** The posting-line construction for
invoices, work orders and both payment types was extracted so that recording
and correcting build the entry from the same code. Two copies would drift, and
the way they would drift is that a corrected document stops matching the one it
replaced by a rounding cent.

**Editing a payment is three ordered steps**, and the order is the whole
difficulty: put the documents the old applications relieved back, apply the new
amounts against those restored balances, then correct the ledger. Applying
first would measure each new application against a balance the old payment is
still sitting on — so raising a payment from 4,000 to 6,000 would be told it
exceeds a balance it is itself the reason for.

**A bug the browser caught and the types could not.** The Edit link on expenses
was gated on `amountPaid` being zero. A direct expense is paid the instant it
is recorded, so that hid the link on every direct expense there was. The gate
is now the same condition the service enforces — whether a live payment is
applied — which is what it should have been read from in the first place.

## Path-style addressing defaults on with a custom endpoint

Storage was configured correctly and still failed, with this on the screen:

    write EPROTO ...:SSL routines:ssl3_read_bytes:ssl/tls alert handshake
    failure:.../rec_layer_s3.c:918:SSL alert number 40

`S3_FORCE_PATH_STYLE` was read as `process.env.S3_FORCE_PATH_STYLE === "true"`,
so anything but that exact string meant subdomain addressing: the request goes
to `ledger-files.abcd.supabase.co` instead of `abcd.supabase.co/ledger-files`.
Supabase's certificate covers `*.supabase.co`, a wildcard matches exactly one
label, so the host has no certificate for that name and aborts the handshake.
Alert 40 is the server saying so, and it mentions neither buckets nor
subdomains nor the setting responsible.

Two changes. The value is now read loosely — `TRUE`, `1`, `yes` and `on` all
mean yes, because someone who typed one of those meant yes and treating it as
no sends them back to the handshake error. And with no value set it defaults to
**on whenever `S3_ENDPOINT` is set**, off otherwise: every S3-compatible
service that is not AWS needs path style, and AWS is the only one with no
custom endpoint. A setting whose wrong value produces a line of OpenSSL
internals should not be one you have to know to set.

`StorageUnavailableError` also translates now. A handshake failure gets a
sentence naming the likely cause and the setting; a signature or access-denied
error says the endpoint answered so it is the key pair. The driver's own words
are kept on the end for whoever needs them.

## Receipt inbox, and why it is not Messenger

The ask was: someone drops a receipt photo in a Messenger group chat and it
appears in GAMIBOOK. **Messenger has no API for that.** Meta's Messenger
Platform covers messages sent *to a Facebook Page* — a person messaging a
business one-to-one. Nothing, official or otherwise, reads a personal group
chat. WhatsApp's Business Cloud API is the same shape: 1:1 with a business
number, no groups. Telegram would work (a bot in a group receives every photo)
and was offered; the choice was phone upload instead.

So: **Files → Receipt inbox**, a mobile-friendly upload that offers the camera
directly, several photos at a time.

**The queue is not a draft expense, and that is deliberate.** `ReceiptUpload`
is its own table rather than an `Expense` with `status = DRAFT`. A photo
somebody snapped is not an accounting record and must never appear in a report,
however incomplete — and the payables screens, the A/P aging and the trial
balance all read `Expense`. A separate table cannot leak into any of them.

**What the reader returns is a suggestion; what a person approves is the
posting.** `approveReceipt` takes its figures from the submitted form, never
from the stored reading — there is a test asserting exactly that with a
deliberately misread total on the row. Every extracted field is nullable and
the prompt says so plainly: a reader that invents a plausible date is worse
than one that admits it could not tell, because the invented one is wrong in a
way nobody notices. Confidence below 0.6 is flagged on the row.

**Extraction failing is not the photo's fault.** A read error is written onto
the row and the receipt stays approvable by hand; only a `ConfigurationError` —
no `ANTHROPIC_API_KEY` — propagates, because that is the operator's to fix and
should not be stamped on every row as though each image were unreadable.
Uploads work with no key at all; the fields are simply blank.

**Images are served through the app, not from a public URL.**
`/receipts/[id]/image` applies the same section check the row does. A receipt
carries a vendor, an amount and often a card's last four digits, and a
guessable public link is a slow leak of precisely that.

Effort is set to `low` on the extraction call. Reading one receipt is not hard
reasoning, and this is a per-photo cost paid every day.

## The receipt inbox says when reading is off

With no `ANTHROPIC_API_KEY` the inbox still worked, but it read as broken
rather than as switched off: every row said "date not read · amount not read",
a banner counted the unread photos, and each row offered a **Read** button
whose only possible outcome was an error naming a setting.

A button that can only fail is worse than no button. With reading off the rows
show when the photo arrived and who added it, the unread banner is suppressed,
Read is not rendered, and the upload panel says plainly that automatic reading
is off and which variable turns it on. `readerConfigured()` is the one place
that asks.

## Google Drive: built, then removed

A watched Drive folder was built — service account, folder sync, linked rather
than copied — and then not wanted. It is removed rather than left switched off:
a table nothing writes to, a scheduler job that always finds nothing, and a
nullable column that can never be null are how a schema stops describing the
system it belongs to.

One piece survives, because it is what was wanted instead: `Expense.receiptUrl`
is now filled in by hand from a **File link** field on the receipt entry form.
Paste a Drive link, and the Expenses list turns it into a click-through. No
folder to configure, no credential to hold, no sync to fail.

`safeExternalUrl` guards it, and that guard is not decoration: the value is
rendered as an `href` on a page other people load, so `javascript:…` typed into
that field would be stored cross-site scripting that looks like an ordinary
link right up until someone clicks it. Only http and https get through, and
there is a test naming the schemes that must not.

The removal migration deletes any receipt row that had no stored copy before
putting `fileKey` back to NOT NULL. Nothing was lost: the sync was never
configured, so no such row existed outside development.

## Two schedulers, deliberately

`vercel.json` declares an hourly cron and `.github/workflows/scheduled-jobs.yml`
runs one at :17. Both hit `/api/cron`, both authenticate — the endpoint takes
Vercel's `Authorization: Bearer` and the workflow's `x-cron-key` alike — so the
jobs run twice an hour.

That is kept, not fixed. The jobs are idempotent, so the cost is a little
duplicated work; what it buys is that either platform can fail without shifts
going unclosed, recurring invoices going ungenerated, or the free Supabase
project being left to pause. The two also fail differently: the GitHub run goes
red and visible, the Vercel one is quiet.

Worth knowing if the deployment ever drops to Vercel's Hobby plan: cron there is
limited to once a day, and the GitHub workflow becomes the only hourly one.


## Close Period: one lock, not a vendor-only one

The ask was a month-end close "for the Vendor section". It is built as a
company-wide close, under **Other → Close Period**, owner-only.

A close that froze bills and direct expenses but left invoices and customer
payments editable would give a closed month a P&L that can still move — which
is the one thing closing a month exists to prevent. So the page sets the
`booksClosedThrough` date SPEC §4.2 rule 4 already describes, and the lock stays
where it was: a single `assertPeriodOpen` inside `postJournalEntry`. Every
document in the app posts through that one function (rule 5), so the close
covers the seven document types, the reversals behind every edit, the same-day
payment delete, and the bank matcher, without any of them being told about it.

Two constraints the column itself does not carry:

- **Month ends only.** `booksClosedThrough` is a plain DATE and would take the
  14th happily. Closing mid-month means a reported month can still change.
- **Only months that have ended.** Closing the month you are standing in
  rejects the rest of today's work with a message about closed books, and the
  way out — reopen, post, close again — is not obvious from the message.

The owner exemption in rule 4 is kept: a non-owner is refused, an owner is
warned and let through. It means a genuine correction to a filed month does not
need the period unlocked and locked again, and the correction is audited either
way. The warning is one component mounted in the app layout rather than pasted
into all fifteen posting forms — it watches the posting-date inputs on the page
(`date`, `issueDate`, `orderDate`, deliberately not the report filters or
`dueDate`) and appears when one of them holds a date inside the closed period.
A form added later is covered without anyone remembering to add it.

Moving the date backwards is audited as `period.reopened` rather than
`period.closed`, and the page shows the trail: reopening a month someone else
closed should not read as a close in the history.

## Delete on every document, under one rule

Delete now sits beside Edit on all seven documents. The rules are not new: they
are the ones the bill-payment delete already used, moved into
`src/lib/ledger/erase.ts` so that every list deciding whether to offer the
button and every action deciding whether to obey it are reading the same
sentence — including the sentence itself, which is what the person who clicked
is shown.

A document can be erased when it is **yours**, **within 24 hours**, **nothing
depends on it**, and **the period is open**. (The first two of those were
dropped later — see *The close is the only clock on delete*.) Outside that,
reversal is the answer and Delete is not offered, because what a delete costs
is real: nothing afterwards shows the document existed except the audit row,
which carries the whole of it, and the gap it leaves in the journal numbering.
Both are deliberate — a missing entry number is the thread an auditor pulls.

"Nothing depends on it" is the one rule that differs per document:

| Document | Also refused when |
| --- | --- |
| Bill | a payment is applied |
| Invoice | a payment is applied, or it has been emailed to the customer |
| Work order | a payment is applied, or it has been emailed to the consultant |
| Sales order | it has become an invoice |
| Payments | a bank line is matched (as before) |

Emailing blocks it because the other party is holding a document with that
number on it. Void leaves a record you can explain; a deletion leaves them
holding a number the books have never heard of.

Three restores happen on the way out, and each exists because the alternative
is a row that lies:

- a receipt approved into a deleted expense goes back to the inbox, not into
  the bin — the photo is the evidence, and whoever mistyped the expense still
  wants to enter it correctly;
- invoices a deleted customer payment settled go back to unpaid, applications
  removed first so the recompute counts live ones;
- a sales order whose invoice is deleted goes back to CONFIRMED, or it is stuck
  marked INVOICED with no invoice and no way back to either state.

**Sales orders are the exception to all of it.** They post nothing, so there is
no entry to erase, no 24-hour window to be inside, no period to be closed
against them and no bank line that can point at them. The only rule is that
nothing has been built on the order. Anyone may delete one at any time; what is
lost is the order number, and the audit row keeps it.

No migration was needed. The immutability trigger's escape hatch — a
transaction-local setting holding the id of the single entry allowed to go —
was already written generically, so the six new erasers open it the same way
the payment delete does.

## Recurring bills post; recurring invoices leave a draft

Both features exist and they behave differently on purpose.

A recurring invoice creates a **draft** (SPEC §7.2). Auto-sending a document
that books revenue and lands in a customer's inbox without anyone reading it is
a mistake you apologise for. A recurring bill **records and posts** on its date.
It goes to nobody; it records what the business already owes. Leaving it for
approval would mean A/P Aging is out of date exactly as long as nobody looks,
which is the problem the feature was asked to solve.

The schedule arithmetic is imported from `invoices/recurring`, not copied. It is
where this kind of feature goes wrong — "the 31st" in February, a fortnightly
cadence that must keep its own rhythm rather than drifting to the nearest month
— and one implementation means one place to be right and one set of tests
proving it.

Idempotency is the `(templateId, scheduledDate)` unique row, claimed before
anything else happens. Not a check-then-write: two schedulers run against this
deployment on purpose (see "Two schedulers, deliberately"), so two overlapping
runs are the expected case and both would pass a check. There is a test that
fires two generators concurrently and asserts exactly one bill.

**Claim, then post — in that order, and not in one transaction.** `recordExpense`
opens its own transaction, because it is the single posting path and stays that
way (SPEC §4.2 rule 5), so it cannot be nested inside the claim. The schedule is
advanced inside the claim, so a crash between the two steps cannot leave the
template due for the same date twice. The cost is that a post which fails after
a successful claim leaves a run row carrying the reason and no expense, with the
schedule already moved on. That is the better trade: the alternative is retrying
a bill that cannot post, every hour, forever. The reason is shown on the screen.

Two consequences worth knowing:

- **The scheduler is not a person**, so what it records has no
  `createdByUserId`. That once made a generated bill undeletable; since delete
  is gated on the period rather than on authorship, a wrong template's output
  can be cleared up while the month is open.
- **A closed period stops it**, because the job is not an owner. The run row
  says so rather than the bill vanishing into a 06:00 log.

Templates cover direct expenses as well as bills, which the ledger treats very
differently — one credits the bank on the day, the other credits A/P. The kind
is therefore fixed after creation, exactly as it is on a one-off expense:
switching it silently would move money between two accounts that mean different
things.

## Bank reconciliation, which SPEC deferred

SPEC §8.4 ends "Reconciliation (statement-balance-to-book-balance sign-off) is
**not** in the MVP. Import and match only." It was asked for, so it is built,
and §8.4a now describes it. This note records the deviation and the two choices
inside it.

**It works over journal lines, not statement rows.** Matching already answers
"what does this statement line correspond to". Reconciliation answers the harder
question — do the two sides agree, and if not, which entries account for the
gap — and the entries that matter are the ones the statement does *not* mention.
A cheque written last week and not yet cashed is invisible to a statement-row
view, and is precisely what reconciliation exists to surface. So the unit is the
journal line against the bank's GL account, and the outstanding total is the
number the feature produces.

**Completing locks what it cleared.** A signed-off statement whose lines can
still be edited or deleted afterwards proves nothing. The lock lives in
`amendPosting` and `eraseEntry` — the two functions every edit and every delete
pass through — rather than in the six delete services, for the same reason the
closed-period gate lives in `postJournalEntry`: one place to be right.

Reversing forward is still allowed, and is the correct correction. It posts on a
later date, stays unreconciled, and turns up on the next statement where it
belongs. Amending is not, because the reversal half of an amend is dated back to
the original (see the note in `amend.ts`) and would change the balance of a
statement someone has already agreed to — the reconciliation would go on
claiming to balance while no longer doing so.

Three smaller decisions:

- **Zero or nothing.** Completion is refused unless the difference is exactly
  zero. A tolerance is how a reconciliation stops being evidence of anything.
- **One in progress per account.** A second person starting one joins the
  first's work. Two people ticking different copies of the same statement is
  not a state worth modelling. Its date and closing balance stay editable while
  open, because a mistyped closing balance is the commonest reason a difference
  will not close, and there has to be a way back.
- **Reopening is owner-only and most-recent-first.** A later reconciliation
  opened from this one's ending balance, so undoing an earlier statement would
  leave every one after it resting on a figure nobody has agreed to.

The unique index on `BankReconciliationLine("journalLineId")` is the guarantee
underneath all of it: a line clears on at most one statement, so the same cash
can never be signed off twice.

## Creating a company, and what was already there

Multi-company was built in from the start and needed nothing: the switcher in
the top bar, `companyId` on every model, `scope.where` on every query, and a
`Membership` per (user, company) so the user list is already per company. Two
businesses on one deployment share the login and nothing else.

What was missing was a way to make the second one. Companies came from the seed
only; the setup wizard at `/setup` configures the first company on a fresh
deployment, it does not create one. So `/companies/new` is the missing half of
"switch between companies".

Four things happen in one transaction, because a company missing any of them is
worse than no company at all — a half-built one is reachable from the switcher
and fails at the first posting:

1. the `Company` row;
2. its document sequences, or the first invoice cannot be numbered;
3. its chart of accounts, or nothing can be posted;
4. an `OWNER` membership for the creator, or nobody can reach it.

Owner-only, because creating one is a grant of access: the creator becomes the
new company's owner, and someone who cannot manage users where they are
standing should not be able to mint a company where they can.

Two smaller choices. A person cannot have two companies with the same name —
not a database constraint, since two genuinely separate organisations may share
one, but a switcher with two identical entries is unreadable. And creating one
switches you into it, because creating a company and then having to find it in
the switcher is a step that exists for no reason.

## Filters as dropdowns, in one form

The work orders list had a row of status buttons above a separate date filter.
They are now two dropdowns in the same GET form.

The row was not just wider than it needed to be: each button linked to
`?status=X` and so silently cleared every other filter. Putting both controls in
one form makes keeping them the default rather than something each link has to
remember. Choosing from either submits immediately, since every option is a
complete answer on its own; only "Custom…" holds off, because submitting before
the dates are typed would filter by nothing.

`FilterSelect` and `PeriodFilter`'s `children` slot are general, so the next
list that wants the same pair gets it without new components.

## Installing pg_dump 17 was not the same as using it

The nightly backup had never run. It failed on its own guard — `Set
SUPABASE_DB_URL.` — because the six repository secrets were never added, which
is the workflow behaving correctly: a backup job that no-ops quietly is worse
than one that goes red, since the thing it protects is invisible until the day
you need it.

The log was worth reading past that line, though. The step above it installs
`postgresql-client-17` and then prints `pg_dump --version`, and the print said
**16.15**. `/usr/bin/pg_dump` is postgresql-common's wrapper, and it resolves to
the version of the cluster it finds running — the runner image's PostgreSQL 16 —
not the newest client on the machine. So `apt-get install postgresql-client-17`
put the binary on disk and changed nothing about which one ran.

That is exactly the failure the step exists to prevent: `pg_dump` refuses to
dump a server newer than itself, so the first run with the secrets in place
would have died against the live database at 02:20 with a version error, and
`pg_restore --list` in the step after would have failed the same way on a 17
archive. `/usr/lib/postgresql/17/bin` now goes on `$GITHUB_PATH` ahead of the
wrapper, and the step asserts the major version rather than only printing it —
a check whose output nobody reads is not a check.

The general shape is worth keeping: the guard that fired first hid a second bug
behind it, and both were in the same twenty lines. Reading only the annotation
would have found one of them.

## The backup checks all six secrets before it dumps anything

The first run with secrets in place got as far as the upload and died on
`Invalid bucket name ""` — five of the six were set, `BACKUP_BUCKET` was not.
By then it had installed a Postgres client, dumped 387 KB out of the live
database and verified the archive, all of which it then threw away.

The workflow already had a guard for `SUPABASE_DB_URL`, written when that was
the only secret whose absence produced a baffling error. The lesson generalises,
and now does: one first step names every missing secret at once, before any
work, so a run that cannot possibly succeed costs four seconds instead of forty
and tells you the whole list rather than the first item on it. The pooler-port
check moved up with it, since it is the same kind of check.

Naming *all* of them matters more than failing fast. Fixing one secret per run,
each discovered a minute apart, is how a five-minute configuration job becomes
an afternoon.

## The close is the only clock on delete

Delete used to need four things at once: your own document, under 24 hours old,
nothing depending on it, period open. The first two are gone. What remains is
the period, and the dependencies.

The window was defended as "a mistake caught the same day", and that turned out
to be a guess about how the books get kept rather than an observation of it.
Errors surface when someone looks — reconciling a bank statement, reviewing the
month before closing it, answering a question from the accountant. All of those
happen days after the entry, and all of them found a transaction that should
never have been recorded and could no longer be removed. A reversal pair is the
right record of a real transaction later corrected. It is a poor record of a
line that was pure mistyping, and it is worse when the ledger fills with them.

The close is the boundary that already means something. An open period is still
being written; a closed one has been signed off and reported from, and the
owner is the only person who can move that line. Hanging delete on it needs no
second rule and no explaining: what you can still change is what has not yet
been closed.

**Authorship went with it.** The author rule only ever made sense as part of
"caught it yourself, minutes ago". Over a month it stops describing anything
useful — an owner tidying up last week's entry is usually not the person who
typed it — and it had a side effect nobody chose: the recurring-bill scheduler
records with no `createdByUserId`, so a bill generated from a wrong template
could never be deleted at all, only reversed, every month, forever.

**What did not move** is everything that is not about time: a bill with a
payment applied, an invoice already emailed, a bank line matched, a line
counted by a completed reconciliation, more than one posting. Those refusals
exist because erasing the document would leave the ledger holding something
that depended on it, and they still say "reverse it instead". `eraseEntry`
still checks the reconciliation lock, and the immutability trigger still
refuses every delete except the one entry id handed to it.

The cost is a real widening: a bookkeeper can now erase a two-month-old
transaction outright, and nothing afterwards shows it existed except the audit
row and the gap in the journal numbering. That is the trade the close is there
to bound — and it is bounded by an owner's decision rather than by a clock.

## A bulk send stops itself, and a stalled batch can be found again

Eighteen work orders went out as nine. The function was killed at its
`maxDuration` mid-loop: nine messages sent and recorded, nine left QUEUED, the
batch never finalised, and the person shown a generic error page.

The per-message design held. Each item succeeds or fails on its own and
`lastEmailedAt` is stamped only on a real send, so the nine that went were
recorded correctly and the nine that did not were untouched. Nothing was lost
and nothing could be sent twice. The two things that failed were both about the
edges of the request, not the sending.

**A pass now stops before the platform stops it.** 45 seconds, checked *before*
each message rather than after — stopping with an upload half-done is the thing
the budget exists to avoid. It finalises and returns, leaving the remainder
queued. At roughly seven seconds a message — render the PDF, upload to Gmail,
throttle — one pass gets through six or seven, which means a large batch takes
more than one press. That is the trade: a bounded pass that always lands
somewhere recoverable, against one long request that works until the day the
batch is one message too long.

**A batch that stopped early is now reachable.** This was the real damage. The
only link to a batch's page was the redirect *after* processing — the exact
line a killed function never reaches. The queue survived in the database with
no way for a person to get back to it, and the "Continue sending" button that
already existed sat on a page nobody could navigate to. The send screen now
lists any batch with messages still waiting, with the count and a link.

The lesson generalises past this screen: work that survives a crash is only
half the job. If the way back to it was on the code path that crashed, the user
cannot tell the difference between "queued, resumable" and "lost".

The budget is a parameter rather than a constant so a test can spend it, which
is how the stall is exercised — a hand-made database state proved the fixture,
not the mechanism, and the first version of the test hid a double-send behind
its own setup.

## Paying work orders in bulk is many payments, not one

Settling eighteen work orders one screen at a time is the same eighteen
decisions typed eighteen times, so there is now one screen for it under
Consultants. The interesting part is what it does *not* do.

**One payment per consultant.** A `BillPayment` names a single vendor, and that
is not an implementation detail to route around. You do not write one cheque to
eighteen people, and a payment carrying several creditors would put the wrong
party on the A/P lines — the control account would still net to zero and the
aging total would still tie, while per consultant the ledger was wrong in both
directions. So a run groups the selection by consultant and records one payment
each, sharing the date, the account and the reference. That is what a
disbursement run actually is.

**Not one transaction.** Each consultant's payment stands alone. Wrapping the
run in a single transaction would mean the eighteenth failing silently unwinds
the seventeen that were right, and a payment run half-recorded is much easier to
finish than one that vanished. Failures are collected and named — "Jocelyn
Superable — a foreign-currency payment needs an exchange rate" — rather than
raised as one error that says nothing about who.

**Refusals are decided before posting, not during.** A consultant holding work
orders in two currencies cannot be settled in one payment, and an amount larger
than the balance is a typo rather than an instruction. Both are found while
planning and shown on the confirmation screen as a list of who was left out and
why. The confirm step exists for exactly this: it is where a selection of
documents becomes a list of payments, and seeing that before posting is the
difference between a run you can check and eighteen postings you have to unpick.

Amounts default to the whole balance and can be edited down, so a part payment
does not send anyone back to the single-payment screen. Ids and amounts are
matched by position, because an unticked row still submits its amount box.

Nothing new posts here: it is `recordBillPayment` per consultant, the same
function the single-payment screen calls. The bulk part is the selecting.

## Profit & Loss by month, and two dates that were not ISO

The same accrual figures as the P&L, one column per month with the period total
beside them. What it is for is the shape of a year rather than its size: a rent
line that doubles in March, a fee that stopped in June.

**The columns are the months the period actually covers.** A period starting on
the 15th gets a first column running from the 15th, headed "Jan 15–Jan 31, 2026"
rather than "Jan 2026". Assuming whole months from the endpoints would make the
first column quietly claim to be a month it is only half of — and then the
columns no longer sum to the total, which is the one property this report has to
have. There is a test that every row and every section sums across its own
months, and another that the totals match the standard P&L over the same period.
A monthly P&L that disagrees with the P&L is worse than no monthly P&L.

**One scan, not one per column.** Twelve `balancesByAccount` calls would give
the same answer and read more like the rest of the reports, but a full year is
the normal case here. One query grouped by account and month, with the account
types joined in SQL so the database does not return every line in the year —
the same shape the dashboard already uses for its six-month sparkline.

Twelve columns do not fit a phone and are not made to: the table scrolls
sideways inside its card with the account column pinned, because a figure whose
row you cannot see is not a figure.

### The bug found on the way

Both existing dates in report links were being built with the *display*
formatter:

    const query = `from=${formatAccountingDate(from)}&to=${isoDate(to)}`;

`parseAccountingDate` takes `yyyy-mm-dd` and nothing else, so `from=01/01/2026`
parsed as null and the export fell back to the fiscal year start. The CSV and
PDF therefore covered a *different period than the screen they were downloaded
from* — and invisibly, because the fallback is the default anyone testing with
a fresh page would already be on. The Trial Balance had the same fault in its
drill-down links, both dates this time, so clicking an account opened it on the
wrong period.

The lesson is the one the `isoDate` / `formatAccountingDate` split was made for
and did not quite finish: machine-readable in URLs, human-readable on screens.
A date in a query string is never the display format.

## Three things the app now does without being asked

Recurring invoices and recurring bills already ran on their own. Three more
join them, and what they have in common is more interesting than what they do:
each was chosen because getting it wrong is *recoverable*.

**Chasing overdue invoices.** The `INVOICE_REMINDER` template had existed since
Phase 8, editable in Settings → Email, with `days_overdue` wired into it, and
nothing had ever sent it. A finished part in a drawer. It now goes weekly from a
week past due, until the invoice is paid or voided.

Weekly-until-paid has an obvious hazard — an unpayable invoice mails forever —
and it was chosen with that stated. Two things bound it: the interval counts
from the **last reminder**, not the due date, so switching this on with a year
of old invoices sends one round rather than fifty-two; and voiding an invoice is
the way to stop chasing something that will never be paid. Customers gained the
`sendEmails` opt-out that consultants already had, so excluding one no longer
means deleting their address and cutting off their invoices too.

`lastRemindedAt` is a separate column from `lastEmailedAt` on purpose. Sharing
one field would make issuing an invoice look like chasing it, and a reminder
reset the "last sent" the screen shows.

**Draining email batches.** A bulk send stops itself at 45 seconds and leaves
the rest queued; that turned an eighteen-message send into three presses of
Continue. A job every fifteen minutes finishes them, so the button is now what
you press when you do not want to wait rather than what you must press to
finish at all. One batch per run, oldest first: a company that queued three
would rather the first finish than all three crawl.

**Linking the obvious bank lines.** Of the three match outcomes only LINK is
safe unattended, and the reason is precise: **it posts nothing**. The payment is
already in the ledger; the bank line is the bank confirming it. A wrong link is
undone by unmatching and the books are exactly as they were. SETTLE and
CATEGORISE both create postings, and no confidence score is worth a wrong
ledger — they stay manual.

Even inside LINK it is timid. `suggestCandidates` already requires an exact
amount within five days; the job additionally requires **exactly one** candidate
**on the same day**. Two candidates for one figure is the case a person should
look at: the same amount to the same party twice in a week is either a duplicate
or two real payments, and guessing is wrong half the time. The five-day
tolerance stays for a person weighing options; it is not enough to act alone.

### Both are off until switched on

`invoiceRemindersEnabled` and `bankAutoLinkEnabled` default to false, per
company, under Settings → Company. The first thing anyone learns about a
misconfigured reminder should not be a customer receiving one. Only reminders
were asked to roll out this way; auto-link got the same treatment because the
reasoning transfers and one more boolean is cheap.

### What stays manual, deliberately

Closing a month, paying anyone, deleting anything, and completing a
reconciliation. Each is a judgement or an irreversible commitment of money, and
the value of the click is that a person made it. Automating a close would only
mean the books close whether or not they are right.

## Nothing on a timer emails a document — reversing yesterday's entry

The drain job sent nine work orders a second time, to nine consultants, and no
one asked it to.

The mechanism, exactly. A bulk send on 28 August was killed mid-loop: nine
messages sent, nine left QUEUED, the batch never finalised. Those nine were then
re-sent **by hand from a new batch**, which is the correct outcome and what the
recipients received. The old batch still held nine QUEUED items. The drain job
deployed on 31 August found that batch — oldest first, status SENDING, items
QUEUED — and did exactly what it was written to do.

Every safety in that code was real and none of them helped. `processBatch` never
sends the same *item* twice; it had no idea those *documents* had gone out
through a different batch. The guarantee was scoped to a batch, and the duplicate
crossed between batches.

Three changes.

**Neither sender runs on a timer any more.** The drain job is gone and the
reminder job is unregistered. The rule is now written at the top of the
scheduler: *nothing here emails a document to anyone outside the company.* A
work order or an invoice reaches a consultant or a customer because a person
pressed a button for it. The recurring runs stay — they record documents, they
do not send them — and so does the bank auto-link, which touches nothing outside
the ledger.

**A queued item whose documents were all emailed after its batch was raised is
skipped**, with that as its reason. This is the guard that would have caught it,
and it protects the manual "Continue sending" button too, which had the same
hole.

**A stranded batch can be discarded.** Until now the only thing you could do
with one was send it, which is the wrong answer when the mail has already gone
another way.

The judgement worth recording is not "add a guard". It is that the drain job was
the one thing on that list whose failure mode was **not** recoverable. Auto-link
posts nothing and unmatches cleanly; a bad reminder is embarrassing but is at
least a message someone genuinely owed. An unwanted send cannot be recalled —
nine people already have it. Reversibility was the stated test for what may run
unattended, and the drain job was let through it because the queue looked like
unfinished work rather than a record of work already done.

## The Supabase Data API is off, rather than covered in RLS policies

Supabase's advisor mailed "Table publicly accessible — Row-Level Security is not
enabled", and it was right. Supabase generates a REST API over the `public`
schema reachable with the anon key, which is public by design; RLS is what
normally stops it. Prisma migrations do not enable RLS, and Supabase's default
grants give `anon` access to new tables in `public`. So every table in the
ledger sat behind an API guarded by nothing.

The obvious response — enable RLS on forty tables and write policies — answers
the advisor by building a lock for a door nobody uses. This app has no
`supabase-js`, no anon key in any environment, and reaches Postgres only through
Prisma. The REST API is pure attack surface.

So it is switched off at **Settings → API → Exposed schemas**. One setting, no
migration, and it cannot affect the app: Prisma speaks the Postgres wire
protocol, not REST. The RLS route also carries a risk this one does not — if the
role in the connection string does not bypass RLS, every screen returns zero rows
until policies exist, which is a much worse Tuesday than an advisor email.

RLS is still worth adding later as a second layer, in case the Data API is ever
switched back on. Second, not first: defence in depth is only depth if the outer
door is already shut.

## Tasks, and why they can never leak a document

A note on a document — "call Robelyn about the rate", "get the signed copy" —
with a subject, a note, a due date, a priority and someone's name on it. Nothing
here posts; it is a to-do list that knows what it is next to.

**Visibility is derived, never stored.** A task on an invoice is visible to
whoever holds SALES, one on a work order to whoever holds CONSULTANTS. The
alternative — a `section` column written at creation — is a copy of the
document's own access rule and free to drift out of step with it. Deriving it
means a task can never be more visible than the document it is about, and the
filter is built as a list of what a person *may* see rather than what to hide,
so a document type added later is invisible until someone names it. A task with
no document has nothing to protect and is visible to everyone.

Bill payments are the one document with two owners: consultants and vendors are
settled on one screen by whoever holds either section, so a task there follows
the same rule.

**Six nullable foreign keys, not a polymorphic (type, id) pair**, matching
`BillPaymentApplication`. The database keeps the reference honest and a deleted
document takes its tasks with it, rather than leaving rows pointing at nothing.
A CHECK constraint enforces the "at most one" the column list only implies — a
task claiming to be about an invoice *and* a work order would appear under two
sections and be listed twice. A second constraint ties `completedAt` to the
status, because a completed task with no completion time is a status nobody can
trust.

**Where the button goes** follows the shape of each screen rather than a rule
imposed on all six. Invoices, sales orders and work orders have detail pages and
get a panel in the sidebar: the button, and the tasks already there with a tick
box. Expenses, bill payments and customer payments are tables, so each row gets
a small Task link showing its open count, and the page renders **one** dialog
that opens on arrival — a dialog per row would be two hundred hidden forms to
make one of them reachable.

### The bug the browser found

The pop-out is a native `<dialog>`: the browser already gives focus trapping,
Escape, an inert background and the top layer, and a bespoke modal gets at least
one of those subtly wrong. It is rendered with `open` so the form still exists
with JavaScript off — and `showModal()` throws `InvalidStateError` on a dialog
that is already open, so the fallback and the effect fought each other and the
error boundary swallowed the page. It closes the inline copy before opening the
modal one.

Worth recording because of how it hid: the server returned 200 with nothing in
its log, since the throw was in the browser. Only the rendered page said
anything was wrong.

## Notes on a party, and the detail pages they forced

Customers, vendors and consultants had no page of their own — a list with an
edit form beside it, which was enough while a party was just a name and some
terms. A note with attachments is not that: it accumulates, it is read rather
than filled in, and it needs room. So each of the three gained a detail page,
reached by clicking the name in the list.

**Consultants and vendors are both `Vendor` rows**, so one `vendorId` covers
both, and the two pages differ only in which section guards them —
`CONSULTANTS` and `VENDORS`. Scoping each page by `kind` as well as by company
is what stops one being read through the other's URL.

**A note belongs to exactly one party**, enforced by a CHECK rather than left to
the columns to imply. A note hanging off a customer *and* a vendor would appear
on two pages governed by two different section rules, and the stricter of them
would be the one that lost.

**Files belong to the note, not to the party.** "The signed contract and the ID
they sent" is one note with two files, and deleting the note takes both — out of
storage as well as out of the database. A bucket quietly filling with files no
row points at is the failure this avoids, so the delete removes bytes first and
rows second: the other order leaves orphans on any storage hiccup.

**Editing keeps the date and the author.** `createdAt` and `createdByUserId`
never move; an `editedAt` appears and the note says "edited". The previous text
goes into the audit trail, which is append-only and therefore the only thing
that will still know what it used to say. Whoever wrote it may change it, and so
may an owner — a note is not an accounting entry, but it is still somebody's
words, and rewriting a colleague's is not a small thing.

The upload is a plain multipart form and the panel is `<details>` rather than a
dialog: several notes may be open at once, nothing needs a focus trap, and the
whole thing works with JavaScript off. Attachments are served through a scoped
route rather than a public URL — these are contracts and IDs about named people,
and the bucket is private for the same reason receipts are.

## The party form moved to the party's own page

Editing a customer used to happen in a panel beside the list — a screen showing
everybody, with one person's fields in the margin. It worked while a party was a
name and some terms. Once the party had a page of its own, the panel was a
second place to change the same record, and the wrong one: nothing on it said
which row you were editing except a heading you had to trust.

So the panel is gone from all three lists. Each page now has **Main
information** and **Notes** side by side, and creating happens on its own New
screen that lands you on the new party's page. The list is a list.

**The forms moved out into components** — `customer-form.tsx` and its two
siblings — because the New screen and the party's page both render them, and
two copies of a form's validation is two places for it to drift. Their server
actions moved to `actions.ts` for the same reason, and gained a redirect to the
party rather than back to the list: after saving somebody you are looking at
them.

**Notes became a table.** A note has facts worth lining up — when, who, and what
it says — and a stack of paragraphs makes those impossible to scan. Date
created, created by, note preview. Clicking a row opens the full text, the
attachments and the edit and delete buttons underneath it.

That expansion is a link to `?note=<id>`, not a client component. The server
already re-renders on every action here, one open row is the entire state, and a
query parameter survives a refresh and works with JavaScript off. A `<details>`
inside a table row would have meant giving up the table.

### Two things called Notes

Customers and vendors already had a free-text `notes` column, and putting a
dated note history beside a field labelled "Notes" made a page nobody could
read. The field is now **Standing note** — one line always shown on the record —
against the dated history beside it. The browser check found this by refusing to
resolve which "Notes" it meant, which is a fair complaint from a person too.

### The Date created column shows a time, in the company's zone

A note is not an accounting date. Accounting dates are plain dates stored at UTC
midnight and rendered straight out of UTC (SPEC §13) — a note's `createdAt` is
an *instant*, and rendering that the same way was wrong twice over: it dropped
the time, and it showed the UTC day. A note written at 07:00 on a Manila morning
is 23:00 the previous day in UTC, so the column said yesterday.

`formatStampInZone` converts through the IANA zone and renders
`MM/DD/YYYY hh:mm AM`, zero-padded on both halves so a column of them lines up.

The zone is the company's own `operatingTimeZone`, not a hardcoded
`Asia/Manila`. It defaults to Manila, so a Philippine company reads exactly as
asked; a company set to anything else gets its own business hours rather than
somebody else's. This matches how the email log already stamps its rows, and
keeps the app DST-safe if a company is ever run somewhere that observes it.

The browser check for this found a second bug beside it: each note rendered a
pair of rows wrapped in a fragment, with the keys on the rows rather than on the
fragment React actually holds in the list. Keyed on the fragment now.

### The party lists lost their Edit column

The name in the first column already links to the record, so a second link in
the last column went to exactly the same place. Two controls for one action is
one more than a reader has to think about, and it cost the width of a whole
column on a table that wants it.

The last column is gone from consultants and vendors entirely. Customers keep
theirs, because Deactivate/Reactivate lives there and that is a real second
action, not a duplicate of the first.

**"New consultant" became "Add New".** The heading above already says which
list you are on, so the button repeating it was noise; the New screen it opens
still names what it is creating.

Two leftovers from removing the edit panel went with it: the card was still
inside a `lg:grid-cols-[2fr_1fr]` grid with nothing in the second column, so the
table rendered at two thirds width with dead space beside it, and the empty
states still told you to add the first one "on the right" — where there was no
longer anything. It is above now, and so is the button.

## A public landing page at gamibook.com

The practice is being sold to new clients, so the address had to stop opening
with a login form. Signed out, `/` is now the marketing page; signed in, it is
the same router it always was — consultants to the time clock, everyone else to
the dashboard. `/login` is untouched, so every bookmark, redirect and invitation
link still lands where it did, and the whole thing stays one deployment with no
new domain, DNS record or OAuth redirect URI to register.

**GAMIBOOK sells the same service BookkeepingPoint does.** The six services, the
four weekly tiers ($350 / $500 / $750 / Custom) and the client recommendations
are the owner's own, supplied as a reference and reproduced as given. The
credential strip — QuickBooks ProAdvisor, Xero Certified, FreshBooks, Wave,
Gusto Payroll, Bill.com — belongs here for the same reason: those certify the
bookkeeper, and the bookkeeping is what is being sold.

**One section exists that the reference does not have**, and it is the reason
the two sites are separate. GAMIBOOK runs on this accounting system, and a
client may or may not want it: "Your books, on your system or ours" puts the two
side by side — the GAMIBOOK platform at $20/month, against staying in their own
QuickBooks, Xero, FreshBooks or Wave at no extra cost. The same one-line offer
repeats in the footer of every pricing card, because a visitor who scrolls
straight to prices should not have to scroll back to learn the software is
optional. The contact form asks which they want, so the first reply already
knows.

**Testimonials are quoted as written.** Two LinkedIn recommendations and three
Upwork reviews, all about the owner by name. They are reproduced verbatim rather
than tightened for flow — editing a recommendation is editing what somebody
said, and a five-star review that has been smoothed out is no longer theirs.

**Copy and prices live in `content.ts`, not in the JSX.** Prices change far more
often than layout does, and hunting for a number inside markup is how a wrong
one survives three edits.

**The contact form opens the visitor's mail client rather than posting.** A form
that POSTs needs somewhere for leads to land, and choosing that before a single
enquiry exists is building for an imagined problem. A `mailto:` works on day
one with nothing to maintain and nothing to leak. The cost is stated in the
component: it needs a configured mail client, and the enquiry only exists once
the visitor presses send. When enquiries start arriving, that function becomes a
server action.


## Self-serve signup and subscriptions (SPEC §16)

Two products are sold on this site and only one of them can be bought with a
button. The bookkeeping tiers are $350–$750 **per week** and the practice has to
agree to take the client — capacity, fit, the state of their books. A public
subscribe button on that means waking up to clients you cannot service, having
already taken their money. So the service sends people to the contact form, and
only the $20/month system has a checkout.

**PayPal, with webhooks.** Hosted subscription links were the quicker option and
were rejected: a plain link cannot say who was checking out, so every payment
would be matched by hand. The API carries our own organization id through as
`custom_id` and back out in every webhook, which is what makes activation
automatic. Matching on the payer's email was the obvious alternative and is
wrong — people pay from a different PayPal account than the one they signed up
with routinely.

**No subscription row means unmetered.** Every organization that existed before
this shipped looks exactly like that, and reading absence as "has not paid"
would have locked the practice out of its own books on day one. Only an
organization that went through checkout is metered.

**Lapsing never costs anyone their records.** A failed payment is tolerated for
14 days — cards expire by accident far more often than people decide to stop
paying — and after that the books go read-only: everything readable, every
report runnable, every export available, nothing new postable. These are
accounting records, and the year-end they are needed for is often exactly when
money is tight. Locking someone out of their own books to collect $20 is not a
trade worth making.

Read-only is derived from the clock inside `standing()` rather than written by a
job. A scheduler that failed to run cannot then silently extend someone's
access, and the answer is right the moment it becomes true.

**The grace clock starts once and is not restarted.** PayPal retries a failed
payment and sends an event for each attempt; if every one pushed the deadline
out, a subscription that never pays again would work indefinitely.

**Every webhook is written down before it is acted on**, keyed by PayPal's own
event id. Retries are ordinary traffic rather than an attack, but a replayed
"payment failed" would restart a grace period and a replayed "cancelled"
arriving after a fresh signup would cancel the new one.

**The return URL proves nothing.** It can be typed, bookmarked or shared, so
coming back from PayPal is not evidence of payment — `completeCheckout` asks
PayPal directly, and checks the subscription id belongs to this organization
before it counts for anything. The webhook reaches the same conclusion
independently; either may be first and both are idempotent.

**Verification failures are refused, not waved through.** With no
`PAYPAL_WEBHOOK_ID` the endpoint cannot tell a real delivery from a forged one,
and it grants paid access — so "cannot check" has to mean no.

### Terms of service

Accepting them is a required checkbox at signup, enforced on the server rather
than by `required` on the input: a box only the browser polices is not a record
of anyone agreeing to anything. What is stored is the **version** as well as the
timestamp, because "they ticked a box once" does not answer "what did they agree
to" — the wording changes, and old consent does not cover new text.

The terms themselves are a working draft written to be accurate about what the
software does and honest about what it does not promise. That is the part a
lawyer cannot supply; the rest — enforceability, consumer law, data protection —
is the part they must. They say so at the top of `src/lib/billing/terms.ts`.


### Nothing is bought with a button

Every prospect books a consultation first. The practice talks to them, agrees
what they need, and sends them the steps if they go ahead — so the landing page
has no checkout on it at all. Both cards in "your system or ours", and all four
service tiers, go to the contact form.

That removed the one self-serve route the previous commit had added. It was
built on the reasoning that $20/month is small enough to sell without a
conversation, which is true of the price and false of this business: the system
is one line in an engagement the practice is agreeing to take on, not a product
sold beside it.

**The signup and checkout code stays, unlinked and working.** `/signup` still
builds a complete account, because the steps sent after a consultation are a
link to exactly that — a client who has already been spoken to should not be
typed in by hand. PayPal stays dormant behind its environment variables until
someone sets them.

With checkout off, `/subscribe` is not an error screen. An account that exists
at all is one the practice agreed to take on and will invoice directly, so the
page says the account is ready and shows the way to the dashboard. The missing
settings go to the server log instead: naming environment variables at a client
reads as broken software rather than as a deliberate arrangement.

## Buttons say when they are working

A server action leaves the page fully interactive while it runs, so a click that
took four seconds looked exactly like a click that missed. People pressed again.
On a form that posts to the ledger, pressing again is a duplicate entry, not a
cosmetic complaint.

`Button` now reads two hooks and shows a pending state from either.
`useFormStatus` covers the enclosing form's action — saving a document, sending
a batch of work orders. `useLinkStatus` covers a navigation when the button sits
inside a `<Link>`, which is how half the buttons in this app are written. Outside
a `<Link>` that hook is a plain context read with an idle default, so it costs
nothing on the buttons that are not links, and it stays false for a route
already prefetched — that navigation is instant and a spinner would only
flicker.

Three signals, because one is not enough on a slow connection. The button shows
a spinner and sets `aria-busy`. It refuses a second press, and it disables every
submit in the form rather than only itself, because a second action started from
the same form is the duplicate we are preventing. And the whole document takes
the system wait cursor, which is what the user actually asked for and what every
desktop application has trained people to read.

**The button keeps full opacity while busy.** The usual disabled 50% says
"unavailable", and a spinning button is the opposite of that.

**The busy cursor is reference-counted.** A navigation can start while a save is
finishing, and the one that ends first must not take the cursor back while the
other is still running. It is released on unmount too — a successful action
usually redirects and takes its own button with it, and without that cleanup the
cursor would spin on whatever page replaced it.

**The implementation lives in its own file, re-exported from `ui.tsx`.** It
needs `useFormStatus` and so must be a client component; marking the whole
module `"use client"` would drag every card, field and table into the browser
bundle with it. Every screen's import path is unchanged, so all ~100 call sites
got this without being touched.

Reduced-motion stops the spinner turning. The cursor still says it is working.

## Removing failed imports from the list

"Recent imports" fills up with the same spreadsheet uploaded four times while
its columns were being fixed. Those attempts staged nothing and posted nothing,
and there is no reason to keep them on the screen.

**Only a discarded batch can be removed**, and the button is absent rather than
disabled on the rest. A committed batch is the provenance of the work orders it
created — each carries `importBatchId` pointing back at it, which is the answer
to "where did this posting come from". A batch still being reviewed is
unfinished work and already has its own Discard button; removing it outright
would be a second way to throw away the same thing.

**Nothing here touches a document.** Deleting a batch removes the upload and the
staged rows nobody accepted. The success message says so explicitly, because
"Remove" next to a row that created three work orders is exactly the kind of
thing someone hesitates over.

**The status is checked, and then the documents are checked anyway.** A
discarded batch created nothing by definition, so the second query is
redundant — until the day it is not. A label disagreeing with the ledger is the
case where the ledger wins, and one count is a cheap way never to orphan a work
order.

The audit entry is written before anything is removed, while the row still
exists to be described accurately. The uploaded file is deleted from storage
first, and a failure there is swallowed: the row is what the user asked to be
rid of, and an orphaned object in the bucket is the lesser problem.

## Sending from a mailbox Google does not run

The practice ran on Gmail, so Gmail was the only way out. A client on Titan,
Outlook or Zoho could not use it at all: the Gmail API refuses to put an
address on the envelope that the authenticated account does not own. For those
companies SMTP is not a fallback — it is the difference between a work order
coming from them and coming from somebody else.

**`EmailConnection` now carries a provider.** GOOGLE keeps the refresh token;
SMTP keeps host, port, encryption, username and a sealed password. Connecting
one clears the other's credentials in the same write — a company moving from
Gmail to Titan must not leave a live refresh token beside its new settings, and
one moving the other way must not leave a mailbox password behind.

**The password is sealed exactly as the Google token is** — same envelope
encryption, same environment key. A mailbox password is every bit as dangerous
as a refresh token and rather more likely to be reused somewhere else.

**Port 25 is refused, not warned about.** It sends the password in the clear,
and a default nobody revisits is how that stays true for years. 465 and 587 are
both offered and TLS verification is not negotiable: a server that cannot prove
who it is gets no password from us.

**Settings are proved against the server before they are stored.** Credentials
that only fail when eighteen work orders go out fail at the worst possible
moment, and the person who could fix them has moved on by then. The errors are
translated too — "the server refused that username and password, and Titan
usually wants the full address" beats `EAUTH`.

**Both providers send the same bytes.** `buildMimeMessage` decides the headers,
the encoding and the attachment boundaries once; the transport only carries
them. Neither gets its own opinion about what a message looks like.

A mailer dependency earns its place here in a way it did not for the Gmail API.
That took a base64 string over HTTPS. This needs AUTH, STARTTLS negotiation,
line folding and dot-stuffing, and hand-rolling those is how a message silently
arrives corrupted at one provider in ten.

### Sender name and reply-to

Which address sends is fixed by the connection and cannot be anything else.
What the recipient *sees* is not: `emailFromName` puts the company's name beside
the address, because a work order from a bare address looks like nobody sent it,
and `emailReplyTo` points replies at a mailbox the app may have no way to send
from. Both live on the Company and are edited in Company settings, where the
section also names the live sending mailbox — "which address is sending" being
the question someone opens that section to answer.

The From header quotes the display name and escapes quotes inside it. A comma in
a company name would otherwise read as the end of one address and the start of
another, and a malformed header is not a cosmetic bug: the server rejects the
message.

### The health check disagreed with the sender about dry run

`/api/health` read `EMAIL_DRY_RUN !== "false"` while the sender read
`=== "true"`. With the variable unset — which is one of the two ways to turn
dry run off — the sender went live and the health check reported that mail was
being suppressed.

That is the wrong way round for the only question this flag answers. A check
that is silent about real mail going out is better than one that actively says
it is not.

The route now calls `dryRun()`, so there is one answer rather than two readings
of the same variable that can drift apart. Covered by a test that walks the
values an operator actually types — `true`, `false`, `TRUE`, `1`, empty, and
absent.

## Editing an account

The code in the chart is now a link to an edit screen, for the accounts a
company added itself. System accounts have no link and the screen refuses them:
the app posts to them by key and every other report quotes their names, so
there is nothing useful to offer and a good deal to break.

**Code, name and description change freely.** Every posting refers to its
account by id, so renumbering 6400 to 5200 moves nothing in the ledger — the
figures before and after are identical and only the sort order of the reports
changes, which is the whole point of renumbering.

**Subtype changes too, and is the reason this exists.** Moving an account from
Expense to Cost of Sales is how gross margin gets corrected after the fact. It
restates every period the account has postings in, so the screen says so before
the save and the confirmation says so after: the figures do not change, where
they are reported does.

**Type is locked once anything has been posted.** An expense reclassified as an
asset silently rewrites every past P&L and balance sheet, and no warning text
makes that safe to offer on a form. Before the first posting it is just a
mistake to fix, so it is allowed then — and the locked select carries its value
in a hidden field, because a disabled one submits nothing and the save would
read it as empty.

The uniqueness check excludes the row being edited. Without that, renaming an
account without renumbering it would report a clash with itself.

## Bookings (SPEC §17)

A booking section: units, rates, a public page strangers can book from, and a
payment step that is a person looking at evidence rather than a card being
charged.

**Nothing posts to the ledger.** A confirmed booking records that it is paid and
stops there. The public page is writable by anyone with the link, and a surface
like that creating journal entries — or customer records — is a far larger blast
radius than a court hire justifies. The income is raised in the books the usual
way.

**Times are minutes from midnight in the venue's own zone, not instants.** A
court opens at 7am local whatever the clocks did overnight. Storing an offset
would mean every daylight-saving change silently moved the opening hour.

**The slot is claimed by a partial unique index, not by checking first.** Two
people can press Book in the same second, and the loser has to find out from the
database rather than from the other player turning up. Prisma cannot express
`UNIQUE … WHERE status <> 'CANCELLED'`, so it is written by hand in the
migration, and `createBooking` reads the constraint violation as "taken".

**A slot with no rate is not for sale.** `priceFor` returns nothing rather than
zero when no rule covers a slot. A court with no price is misconfigured, and
quietly selling it for nothing is the worst possible reading of that.

**The price comes from the stored rates, never from the request.** So is the
company — it comes from the slug. A posted amount is a number a stranger chose.

**Holds expire; paid bookings never do.** An abandoned form must not keep a
court off the market, so an unpaid hold has a deadline and the grid ignores one
that has passed. The moment proof of payment arrives the deadline is cleared:
somebody has now sent real money, and a sweep taking their slot back because an
admin was asleep would be indefensible.

**The reference is six characters from a 32-letter alphabet**, with I, L, O and
U removed — nothing that sounds alike down a phone or reads as a digit. It is
also the only credential on the booking page, which is why it is random rather
than a counter: a sequential number would let anyone read every booking the
venue has by counting.

**Proof of payment is served through the app, never from a public bucket URL.**
It is a screenshot of somebody's bank account. The Content-Type is derived from
a short allow-list rather than echoed from the upload, because a filename chosen
by a stranger is not a safe thing to hand back as a header.

**Bookings are their own section.** A front desk that takes bookings should not
also be able to read the profit and loss, and reusing SALES would have given it
invoices and receivables too.

**Every email is a reply to something a person just did** — uploaded proof,
pressed Confirm. Nothing here sends on a schedule or on its own. All of them are
best-effort: a venue with no mailbox connected must still be able to take
bookings, and a booking already paid for must not be lost because a mail server
was slow.

THE PICKLE FARM ships in the seed as a working example — three courts, 7am to
11pm, off-peak 200 / peak 350 / a weekend rule that sits on top of both by
priority — because a booking page with no units and no rates shows nothing at
all and reads as broken rather than as empty.

### A booking became a group of slots

A booking used to *be* a slot. It is now a **group**: two hours on one court, or
the same hour across three, is one booking and one payment. A different day is a
different booking, because that is how the venue wants to be paid and because a
part-paid booking spanning a week is a thing nobody can reason about at the desk.

**The slot row survives**, because it is what the partial unique index guards —
the claim on one court for one hour. Everything about the booker and the money
moved up to the group. The status is on both: the group owns it, and the slot
copies it because the index has to read it there.

**The migration carries existing bookings across** rather than dropping the
columns and taking them too. Each becomes a group of one, keeping its reference,
so somebody holding a slip of paper with ABC-123 on it still finds their booking.
Written by hand for that reason; the generated version would have been a data
loss.

**A group is written in one statement**, so losing any one slot to the unique
index rolls the whole thing back. A booking that got three of four slots and
failed on the fourth would be a partial booking nobody asked for and nobody
could price.

**An expired hold cancels the whole group**, not the one slot that was asked
for. Half an expired booking is not a state anyone can act on, and the booker
was never going to pay for part of it.

**Selection lives in the URL** as repeated `pick` parameters rather than in
client state. The page stays a server component, the back button works, and a
half-filled selection survives a refresh or being sent to somebody else. A pick
that has since been taken drops out quietly on the next render rather than
failing at the end of the form.

**There is a ceiling of twenty slots per booking.** A public form should not be
able to take a venue's whole week in one request, and nobody legitimate meets it.

### A payment QR on the booking page

Most Philippine payments are a scanned QR, and typing a GCash number off a
screen into a phone is the step where bookers give up. The venue uploads its QR
in Bookings → Settings and it appears beside the payment instructions on the
page the booker lands on, with the amount repeated there so nobody has to
scroll back for it.

**Stored, not linked.** A payment QR hotlinked from somewhere else is a payment
QR somebody else can change, and the thing it points at is a bank account.

**Served from a public route**, because the people who need it have no account —
that is the whole point of the booking page — and it is not a secret anyway: it
is the same code printed on a sign at the counter. It is refused for an
unpublished venue, so one that is not open yet gives nothing away.

**The Content-Type comes from a short allow-list of image types**, never echoed
from the uploaded filename. Otherwise an uploaded "QR" gets served as HTML and
runs on the booking page.

**The image sits on a white ground whatever the theme.** A transparent PNG over
a dark page is a QR that will not scan, and the failure looks like the camera's
fault rather than the page's.

**Saving the settings form never loses the QR by accident.** The field is only
touched when a new file is sent or the remove box is ticked, so editing the
opening hours does not quietly clear it.

## A held slot is not a booked slot

The public grid used to draw everything unavailable the same way: "Booked",
whether the venue had been paid or a stranger had merely opened the form ninety
seconds ago. Two different facts, and the grid asserted the stronger one.

**"Pending Reservation" for a slot that is held or waiting on a payment being
checked.** That booking can still lapse when the hold expires, or be turned down
when the proof does not add up, and the slot goes straight back on the market.
Telling the next person it is sold is claiming more than the venue has — and the
person reading it is deciding whether to come at all.

**"Booked", on a grey ground, only once somebody has paid and a person has
checked it.** The fill is what makes a full day legible at a glance; the two
unavailable states look different because they mean different things, and the
one that is final is the one that reads as solid.

The grid still refuses both: neither is a link, and the unique index that stops
double-booking has not changed. This is about what the page says, not what it
allows.

## A clock on the hold, and what happens when it runs out

A hold has always had a deadline, and the grid has always ignored an expired
one. What was missing was everything a person could see: the booker was shown a
pay form with no indication that it had a shelf life, and the venue's "Awaiting
payment" list filled with people who were never coming.

**The countdown is told, not enforced.** The server decides the hold: the grid
frees the slots, the upload is refused, the sweep cancels the row. The clock on
the page only says what is about to happen — a page that quietly stops working
is the failure this replaces.

**Its seconds come from the server, its ticking from the browser.** A device
whose clock is ten minutes out would otherwise show a countdown that disagrees
with the booking. The deadline is pinned at mount and read off elapsed time, so
a backgrounded tab returns shorter by however long it was away rather than by
one tick.

**Expiry is settled at read time, and swept afterwards.** `isExpiredHold` needs
no scheduler, so the page, the grid and the proof upload agree the instant the
minute passes — on a serverless host with nothing running between requests, that
is the only thing that could be true. `expireStaleHolds` then writes down what
the readers already assume, so the lists a person works from are accurate rather
than quietly filtered.

**Nothing is emailed when a hold lapses.** The booker's own page tells them when
they look at it. An unprompted message about a reservation somebody abandoned is
noise, and the scheduler sends nothing to anyone outside the company by design.

**Taking payment for an expired hold is refused.** The slots are back on the
market the moment the minute passes, and somebody else may already have them —
accepting proof of payment after that is how two parties arrive for one court.

**The default hold is fifteen minutes**, and remains a per-venue setting. Only
the default moved: a venue that has already chosen its own hold length keeps it,
because a stored value is a decision somebody made.

## Making it feel fast

The app was doing a surprising amount of waiting for work it had already done.

**The same membership row was read three times per page view.** The shell
resolves the active company and builds a scope; the page then does it again for
its own section. Three sequential round trips for one row, before either had
fetched anything of its own. They are now memoised with React's `cache`, which
is scoped to a single request and shared with nothing else — so the guarantee
holds exactly as written (membership is read from the database on every request,
never from the session) while asking twice costs nothing. The shell's two
independent questions — which companies, which one is active — now go together
rather than one after the other.

**Nothing was prefetched, because nothing had a loading state.** Next skips
prefetching a dynamic route entirely unless the segment has a `loading` file, so
every click sat on the old page until the server had finished the whole render,
with no sign anything was happening. One skeleton for the app segment turns that
into an immediate transition and lets the shell be fetched before the click.

**Picking a slot was a round trip.** The selection lived in the query string, so
ticking three courts meant three navigations and three full re-renders of the
grid — on the one interaction every booker uses, on a phone, on mobile data. It
is browser state now, with the URL kept in step through the history API so a
half-made selection still survives a refresh and can still be sent to somebody
else.

None of this moved a decision to the client. The server still prices every pick
from the stored rates and still claims the slot with a unique index, so a
browser sending a stale, forged or impossible selection is refused exactly as
before. The e2e test for it types a name between two picks and checks it is
still there: a round trip would have wiped it.

## One booking, several days

A booking was one day by design, on the reasoning that a part-paid booking
spanning a week is hard to reason about at the desk. In use that was wrong: a
booker who wants Monday and Wednesday was being asked to pay twice for one
decision, and the venue to check two payments from one customer.

**The day belongs to the slot, not to the booking.** `Booking.date` already
existed, so nothing had to be migrated — only the assumption that every slot in
a group shares a date. `BookingGroup.date` is now the *first* day the booking
covers, which is what the admin list sorts by and what "when does this start"
means.

**Every day is priced on its own weekday.** A Saturday slot inside a booking
that starts on Friday is charged at the Saturday rate, because that is the rate
the venue set for Saturday.

**The horizon is checked per day, not per booking.** A venue offering ninety
days cannot be made to take a day a year out by sending it alongside one it does
offer.

**The selection survives moving between days**, which is what makes any of this
reachable. Changing day is a real navigation — only the server knows what is
free on a day it has not drawn — so the picks ride along in the query string,
and each day tab carries a count badge, because the strip is a window and the
rest of the selection is off-screen.

**The strip shows two weeks at a time whatever the horizon.** Ninety tabs is a
scroll nobody finishes. Arrows move a week, and a date box reaches any day
inside the horizon directly. The default horizon is ninety days; a venue that
has already chosen its own keeps it.

**What a day's slots cost is still decided by the server**, per slot, from the
stored rates — the browser only says which times it would like, and a selection
that has gone stale is dropped before the form is sent rather than failing at
the end of it.

## Changing the day should not reload the page

Moving along the date strip was a navigation: a click re-rendered the entire
booking page on the server — header, strip, summary panel, form — to change the
one table that had actually changed. On a phone, a second of nothing happening
on the control bookers touch most.

**The browser asks the one question that changed.** `/book/[slug]/day?date=…`
answers with that day's grid and nothing else: 8 KB against the 67 KB of a full
page render. The page swaps the table in place, so the selection, the scroll
position and anything half-typed in the form all stay where they were.

**Days either side are fetched before they are asked for**, as is any day the
pointer rests on. Walking the strip is what people actually do, so by the time
the click lands the answer is usually already here and nothing waits at all.

**One piece of code draws a day.** `dayPayload` serves both the first paint and
every day fetched afterwards, so the two cannot drift into disagreeing about
what a day looks like.

**The tabs are still real links.** Without JavaScript they navigate as before,
and the click is only taken over when there is something to take it over with —
which is also what makes "open in a new tab" keep working.

**A cached day is for drawing, not for deciding.** Availability can change
underneath it, so a slot acted on is still checked by the server when the
booking is written; the cache only decides what is on screen.

## Two reasons a page took seconds to open

**Nothing in the header was ever fetched before it was clicked.** Next prefetches
links it can see, and a link inside a closed dropdown is not one — so the first
request for every page in this app was made at the instant somebody clicked it.
Reaching a group now warms its pages: hovering, focusing or touching the group
button fetches all of them, once each per visit. That is the earliest honest
signal that one of them is wanted, and it buys the width of the menu plus
however long it takes to read it. Measured on a production build: the new page's
frame appears in 70–90 ms instead of after the whole round trip.

**Two heavy libraries were being loaded by screens that never used them.**
`@react-pdf/renderer` is a renderer, a font subsetter and a layout engine;
`exceljs` is a zip writer, an XML parser and a spreadsheet model. Both were
imported at the top of modules that other things import for unrelated reasons —
the booking confirmation email pulled in the PDF renderer, so the Bookings
screen paid to evaluate it on every cold start without ever rendering a page of
anything; the Banking screen did the same with ExcelJS. Both are now loaded
where a document is actually produced. The server chunks came down from 55 MB to
50 MB, and the routes that never make a PDF or a spreadsheet no longer evaluate
the code that does.

Neither of these is the whole story on a serverless host: a function that has
gone cold still has to start, connect and warm its query engine before it can
answer at all. That is a platform setting rather than a line of code, and it is
worth looking at next if pages still stall after a few minutes of not being
used.

## Being findable

The site had no sitemap, no robots file, no canonical URLs and no structured
data, and its fallback description was the product's internal one-liner —
"Small-business accounting with consultant time tracking", written for whoever
was reading the repository rather than for anyone deciding whether to hire.

**Private by default.** `robots.txt` is `Disallow: /` with a short allow-list,
not a blocklist of app screens. A blocklist needs editing every time a screen is
added, and the day somebody forgets is the day `/invoices` turns up in a search
result. `/_next/` stays allowed, because a crawler that cannot fetch the CSS
judges the page as unstyled soup.

**The gate was blocking the files that matter.** `/robots.txt`, `/sitemap.xml`
and the social image all answered with a redirect to `/login`, because the
middleware treats anything unlisted as private. A crawler reads that as a site
with no sitemap, and a shared link shows no image. Both failures are silent,
which is exactly why they survive.

**The practice is marked up as `ProfessionalService`, not `LocalBusiness`.** The
work is remote, so there is no shopfront to give an address for, and inventing
one is a lie a search engine is entitled to act on.

**The testimonials are deliberately not marked up.** Reviews a business
publishes about itself are not eligible for review rich results; tagging them as
though they were earns a penalty rather than a star rating.

## Lines can be moved

The order of lines on a document is information — a work order reads by date, an
invoice groups charges the way the customer thinks about them — and the rows
arrive in whatever order a spreadsheet import or a day's typing produced. Until
now the only way to move one was to retype four, which is the kind of work
people stop doing, and then the document reads wrongly forever.

**Two ways to do the same thing, on purpose.** A row is dragged by its grip, and
Alt+↑/↓ moves the row under the cursor. The drag is what people reach for; the
shortcut is faster for anyone already typing, and it is the one that works with
no pointer at all.

**Pointer events, not HTML5 drag-and-drop.** The HTML5 API does not fire on a
touchscreen, and its drag image of a table row is a ghost of one cell. Dragging
here reorders as the pointer passes each row's midpoint, so what is on screen
during the drag is the result and there is nothing to interpret when the finger
lifts.

**Only the grip starts a drag.** These rows are full of text fields, and a row
that moved when somebody tried to select a word in it would be unusable. The
grip also carries `touch-action: none`, without which a drag on a phone scrolls
the page instead of moving the row.

**The cursor travels with the row.** Moving a line while mid-edit and landing
somewhere else defeats the point, so the same column keeps focus in the row's
new position.

**The grip is skipped by Tab.** Tab through a document walks the fields;
stopping at a control with a keyboard shortcut of its own would slow down the
thing the line editor exists to be fast at.

**Nothing changed on the server.** Lines are written with `lineNumber` from
their position in the submitted form and read back in that order, so the order
on screen is already the order that is stored.

## A month of a client's spreadsheet, imported in one upload

Clients keep their expenses in their own workbook long before they keep them
here: a KASAGAMI sheet arrives as MONTH | DATE | NUM | NAME | DESCRIPTION |
AMOUNT | ACCOUNT | LINK TO FILE, five hundred rows to a year. Retyping that is
the work people pay to avoid, so the sheet is read as it is.

**The sheet's words are not this company's accounts.** "Materials", "Tools &
Equipments" and "Labor" are the client's vocabulary; the chart of accounts is
ours. The preview exists for exactly that gap — each distinct category is
listed once, mapped once, and the answer is remembered on the account
(`Account.importAliases`), so next month's sheet maps itself.

**A category nobody has mapped yet is a question, not a fault.** The first
version counted an unmapped category as a broken row, which made the preview
open at "Import 0 expenses · PHP 0.00" with the button disabled and no way to
tell a sheet that needs mapping from a sheet that is wrong. Rows now count
towards what is about to import, and towards the file's total, while that is
all that stands in their way; only a missing date, an unreadable amount or a
missing payee reads as red.

**MONTH is not imported.** It restates the date, and a column that duplicates
another is a column that will one day disagree with it.

**One payment account for the file.** The sheet does not say what each row was
paid from, so the preview asks once and every row posts as paid — `DIRECT`,
status `PAID` — out of that account. Inventing a per-row answer would be
guessing at other people's money.

**Committed in chunks of sixty, from the browser.** Five hundred postings do
not fit in the sixty seconds a serverless function is given. Each call takes a
chunk, marks the rows it imported and reports what is left; the page keeps
asking until it is finished and shows how far it has got. Rows already imported
are skipped, so a reload, a dropped connection or a second press continues
rather than duplicating.

**The same file twice is warned about, not blocked.** The upload is hashed and
a previous committed batch with the same hash is named on the preview. A client
re-sending July with three rows added is ordinary; refusing it outright would
be wrong, and silently taking it twice worse.

**Nothing is recorded by uploading.** The staged rows are an `ImportBatch` and
nothing else until somebody presses the button, and every posting goes through
`recordExpense` — the same path the manual form uses — so the ledger cannot
tell an imported expense from a typed one.

## An import that cannot be killed by a clock

The first real file — 483 rows of KASAGAMI's year — stopped with
`FUNCTION_INVOCATION_TIMEOUT`. Sixty rows a request was a guess at how much
work fits in a minute, and a guess about other people's hardware is wrong
eventually.

**The chunk stops on the clock, not on a row count.** A request posts until
its budget is spent (fifteen seconds short of the function's limit, derived
from `maxDuration` so raising one raises the other) and hands back whatever it
reached. It always does at least one row, so no budget can stall the import.
Timing cannot be wrong the way a row count can: a slow day means fewer rows
this request, not a killed one.

**A killed request was never a lost one, and now it is not a stopped one
either.** Rows are marked as they post, so the only cost of a dead request is
the round trip. The browser now retries a chunk up to three times, with the
host's own timeout page translated into a sentence rather than printed as
HTML, and the button becomes "Resume" if it eventually gives up. Nothing is
imported twice — the server skips rows already done.

**A row the ledger refuses is written down on the row.** Previously a refusal
— a closed period, most often — left the row untouched, so every later chunk
met it again at the head of the queue and spent its budget failing in the same
way. The reason is now stored against the row, which both keeps the chunk
moving and puts the real cause in the rejects file.

**Rows are posted one at a time on purpose.** Journal numbering allocates
through a per-company lock, so posting in parallel would queue on that lock
anyway while making a failure far harder to reason about. The way to make the
import faster is to shorten the distance between the function and the
database, not to run more of it at once.

## Postings move by being answered, not by being edited

Miscoding is the commonest thing to fix in these books, and fixing it one
document at a time is why it does not get fixed. The screen is bulk — filter
an account and a period, tick the rows, name the account they belong in — but
what it does underneath is single file, and deliberately plain.

**No line is ever edited.** A reclassification posts a new balanced entry for
each line: the destination takes the amount on the same side the original had
it, the source gives it back on the other. A credit sitting in an expense
account moves as a credit. The original stays exactly where it was written,
which is what keeps a signed trial balance true and what lets the correction
be read as a correction rather than discovered as a discrepancy.

**One entry per line, dated to that line.** A July error fixed in October
belongs in July, the same rule `amendPosting` already follows. The cost is a
batch of 200 producing 200 entries rather than one summary entry — which is
the right cost: a summary entry cannot be traced back to the posting it
answers, and tracing is the whole point. A single date for the whole batch is
offered, and recorded as a choice that was made.

**A closed period stops everything, not just the closed rows.** Posting the
open half of a selection and silently dropping the rest leaves somebody
believing a correction is done when half of it is not. An owner can still post
through, because that gate is theirs to open (SPEC §4.2 rule 4).

**Control accounts are refused.** A/R, A/P and retained earnings reconcile
against documents and the year's close; a hand-moved line out of one breaks
that silently. The error says to correct the document instead.

**Reconciled lines are refused, and say so in place.** Moving cash that has
been ticked on a signed statement would make the reconciliation claim to
balance while no longer doing so (SPEC §8.4a rule 3). The row still appears in
the list, greyed, with the statement date on it — a row that simply vanished
would leave somebody hunting for it.

**"A posting is in one place at a time" is a unique index.** `activeSourceLineId`
holds the line's id while the move stands and is cleared on reversal. A
double-clicked button, or two tabs racing, loses on the index rather than on
our checking — and clearing it is what allows a line to be moved again after a
reversal, which is exactly what somebody does when the first destination was
also wrong.

**The confirmation step is not politeness.** The button does not post: it
produces a summary — how many, out of where, into where, dated how, why — and
that summary carries the button that posts. Everything on this screen is a
hundred postings against months that have already been reported on.

**Documents keep their own account.** An imported expense still says Supplies
even after its posting moved to Fuel. Editing it as well would mean the thing
that is signed and filed no longer matches what was signed and filed; the
ledger is where the meaning lives, and the ledger is right.


### Revised: the batch is decided whole, then posted in pieces

The first version put the whole batch in one transaction, on the grounds that
half a correction is worse than none. The first real use — a few hundred lines
— proved that reasoning was answering the wrong question: the batch did not
post half, it posted *nothing*, because a posting is a couple of dozen round
trips and the interactive-transaction ceiling is twenty seconds. All the user
saw was "Something went wrong".

The decision and the work are now separate things. **Planning** runs every
check against every line, then writes the batch down with its lines
*reserved* — claimed by the same unique index that stops a line being moved
twice — and no entries on them. Nothing has moved in the ledger at that point.
**Posting** then works through the reservation in chunks, each entry in its
own small transaction, stopping fifteen seconds short of the function's limit
and handing back what is left. The batch's page is where that runs, shows how
far it has got, and picks it up again if a laptop closes mid-run.

What this gives up, and what replaces it: a batch can now be part-posted. It
cannot be half-decided — the closed period, the control accounts, the
reconciled lines and the already-moved lines are all settled before the first
entry — and it cannot be taken by somebody else while it waits, because the
lines are reserved. A part-posted batch says so on its own page and in the
history, and undoing it reverses what posted and releases what did not. "Half
a correction" was never the real risk; a correction nobody could make was.

**Undoing is chunked for the same reason.** Reversing three hundred entries is
three hundred postings. A batch being undone is a state it sits in, so the
work can stop and resume, and no new entries can be posted into it meanwhile.

## A party's record has two faces

Opening DAVAO LIGHT showed their terms and their notes, which is not what
anybody opens a vendor to find out. The question is what we have had from
them and what we still owe, and the answer was spread across three screens:
expenses, work orders and bill payments, each filtered by hand.

**Tabs in the address, not in the browser.** Details and Transactions are two
questions about the same record, so each has its own URL. A tab held only in
React state cannot be linked to, does not survive the redirect after a save,
and loses its place on a back button.

**Documents, not postings.** The transactions tab lists bills, direct
expenses, work orders and payments — the things a person recognises. The
general ledger already shows the debits and credits, and a reader looking up
a supplier does not want them.

**Each document in its own currency, totals in base.** A USD bill reads in
USD with its base-currency value beneath it. The three totals across the top
are base currency only, because adding currencies together is the one thing a
total must never quietly do.

**A draft work order is shown but not counted.** Nothing has posted for it, so
including it in "total billed" would make the page disagree with the ledger;
hiding it would make the page disagree with the work orders screen.

**The closed tab costs three counts, not three queries of rows.** The tab
label carries the number of documents, and fetching every bill to put a digit
in a label would have made the details page slower for everyone who never
opens the other tab.

## The transactions tab opens first, over a period, and leaves as a file

**Transactions is the default tab.** Clicking a name is a question about
money — what have we had from them, what do we still owe — far more often
than it is a wish to change their payment terms. Details is one click away,
and both saves and the notes form now return to it, so editing never lands
somebody on a page they were not working on.

**The period is in the address.** From, To and the usual presets, with the
same ranges every report offers; a filtered account is a link that can be
sent to an accountant. No period is still the default, because a vendor's
history is short enough to read and hiding it behind a date range would be a
worse first impression than a long list.

**The totals follow the filter.** Billed, paid and still owed are computed
from the same rows the table shows, so the three figures at the top are
always the figures underneath them added up. A period that excluded a bill
but kept it in the total would be a bug nobody could see.

**Export writes two amount columns.** Each document's own amount in its own
currency, and the base-currency value beside it, with only the base column
totalled — the same rule the screen follows. Payments go in negative, so the
column reads as a running account rather than a pile of positives, and the
dates go in as dates so Excel can sort them.

## No expense without a reference

The reference is the document: the OR number, the supplier's invoice, the
cheque. It is what an auditor asks for first, and now that a party's account
opens a transaction by its reference, a blank one is a row nobody can follow.

**Refused in the ledger, not only in the form.** `recordExpense` and
`updateExpense` reject a missing or blank reference, so the rule holds for
the forms, the spreadsheet import, a receipt turned into an expense and
anything written later. A required field on the form alone is a suggestion
with a nice error message.

**Records nobody types supply their own.** A recurring bill with no
reference on its template posts as `REC-202507-9F3A21` — the month it ran
for and which template ran — and an expense made from a receipt takes the
receipt's own id. Exempting the automatic paths would have left the column
patchy in exactly the places nobody is watching.

**The import's NUM column is now required.** A sheet without it is refused
at the upload, with one message, rather than at the commit with five hundred.
A row with the column blank is a rejected row: red in the preview, left out
of the import, and in the rejects file to be fixed and uploaded again.

**Existing records are left alone.** Rows already posted without a reference
keep showing "—", and the transactions tab opens those by their type
instead. Back-filling a number nobody has would be inventing evidence.

## An expense has a page of its own

A reference on a party's account promised the document and delivered the
list it happened to be on, with the edit form open somewhere down the page.
`/expenses/<id>` is the document: what was bought, what it was coded to,
what settled it, and the entry it posted, with a link to the journal.

**Who may read it is decided by whose bill it is.** Supplier bills belong to
the Vendors section, consultants' to Consultants, and both live in one
table. So the section is checked after the expense is found, not before: a
single section gate at the top of the page would either shut out half the
people entitled to read it or let the wrong half in.

**Editing stays where it already lives.** The page links to the list's edit
form rather than growing a second one. Two forms writing the same record is
how they come to disagree.

**One page for all four kinds.** Direct expenses, supplier bills and
consultant bills are one model and share it; work orders and payments
already had pages, so the transactions tab now links straight to whichever
is right for the row.

## Recording, reading and correcting are three screens

The record form lived in a column beside the expenses list, and editing a row
re-rendered that column with the row in it. So "open this transaction" meant
a hundred other rows on the same screen, with the one being worked on in a
narrow strip at the side — and on a phone, below all of them.

**Three addresses.** `/expenses/new` records, `/expenses/<id>` reads,
`/expenses/<id>/edit` corrects. Each is a screen with one job, and each can
be linked to, bookmarked and returned to.

**One form component behind all of them.** A direct expense, a supplier's
bill, a consultant's bill, new or being corrected — the same fields in the
same order. Four copies would have drifted, and a person should not have to
find "Reference" again on each screen.

**The actions moved out of the page.** They were closures on the list; they
are now exported actions that take the section they were reached through as
an argument rather than reading it from the form. A hidden field claiming to
be the Consultants section would otherwise have been a way into a
consultant's bill.

**Recording lands on the document.** Not back on the list: what was just
recorded is what somebody wants to see, and the document is where editing,
tasks and payments now are.

**The consultant bills screen got the same treatment**, because the two
screens sit beside each other in the same app and one of them keeping a form
in a side column would just be the old problem in a quieter place.

## Voiding an expense, and what it is not

The ledger could void an expense from the day it was written; no screen ever
offered it, so the only way to undo one was Delete, which is allowed in far
fewer cases and leaves nothing behind.

**Void keeps the document and reverses the posting.** The expense stays on
file with everything it said, marked void, and a reversing entry puts the
accounts back. Delete removes it as though it had never been recorded, and
is only possible while nothing has been built on it. Both are now reachable
and the confirmation for each says which is which.

**Dated to the expense by default.** The reversal lands in the month the
expense was in, so that month nets to nothing and no other month moves —
the same reasoning an amendment uses. The date is offered on the
confirmation because a closed year is sometimes corrected in the open one
instead, and that is the accountant's call.

**A reconciled entry cannot be voided.** This was a real hole: voiding
reversed the posting without asking whether a signed-off bank statement had
already cleared it, which would have left the reconciliation claiming to
balance while no longer doing so. It now refuses with the same message an
amendment gives, naming the statement.

**The button is only shown where it would work.** A paid bill must have its
payments reversed first and a void expense is already void; the service
checks both again, so the button is a courtesy rather than the guard.

## Purchase orders are sales orders, not work orders

Vendors needed what consultants have: a document you raise, send, and act on
later. The shape is the work order's, and the accounting deliberately is not.

**A purchase order posts nothing.** A work order commits to a consultant's
fee, so approving one lands in accounts payable. Ordering cement owes the
supplier nothing until the cement turns up, so issuing an order allocates its
number, makes it sendable, and leaves the ledger alone. The cost arrives with
the bill — which the order makes, in one press, through the same
`recordExpense` every other bill goes through. The order and the bill point
at each other afterwards.

**It can still be edited after issuing.** An invoice never could, but an
order is a request rather than a record of something that happened, and
vendors get phoned and asked for two more sheets of plywood. Once it has
become a bill the bill is the record, and that is what gets corrected.

**One bill per order, coded to one account.** An expense carries a single
account; an order's lines may be coded to several. Where they agree the bill
takes that account, and where they do not the receive screen asks. Splitting
a received order across several bills is a bigger feature than this one.

**One send engine, two documents.** Work orders and purchase orders are
emailed by the same code: the same batch, the same "who could not be emailed
and why", the same budget that stops a pass before the host kills it. What
differs — the table, the number's name, the template, the placeholders —
lives in `sendable.ts`, so the engine never asks which kind it is carrying.
`EmailBatchItem.workOrderIds` became `documentIds`, renamed rather than
replaced, because the batches already sent still have to say what went in
them.

**One import engine too.** The sheet is the same shape, so the same parser
and validator read it; the party column is matched against vendors instead
of consultants, and what comes out is a draft purchase order rather than a
draft work order. A consultant's name in a vendors' sheet does not match —
the two lists are kept apart, as their sections are.

## A work order is a commitment; the bill is the payable

SPEC §8.1 says approving a work order posts the A/P entry. The user asked for
a different shape, and it is the right one: **approve, convert to bill, pay
the bill.** This supersedes that paragraph of §8.1 — code comments call the
new arrangement §8.1b, and credit notes §8.5, neither of which is in the
spec file.

**Approving now posts nothing.** It allocates the number and makes the
document sendable, exactly as issuing a purchase order does. A work order is
a promise about work that may not have happened yet; the cost belongs in the
month the work did, and that is what the bill is dated.

**Converting posts the work order's own lines, not one lump.** The bill is an
`Expense` carrying a single account, but the posting behind it is built from
the work order's lines, each to its own account — so a recovered cash advance
coded to Advances to Consultants still lands there. The bill is labelled with
the largest line's account, the work order's number becomes the bill's
reference, and the two point at each other. Converting many at once works
like bulk approve: one posting each, and one that cannot be billed names
itself and leaves the rest billed.

**Work orders raised under the old flow keep working exactly as they did.**
The migration marks every work order that already has a posting with
`postedOnApproval`, and everything that looks at payables — the aging, the
open-documents list, bulk pay, the party account — asks that flag rather than
assuming. Those orders are still paid as work orders, on their own page and
on Pay work orders; new ones never appear there. Nothing was rewritten in the
ledger to make the two agree, because rewriting history to simplify a code
path is not a trade worth making.

**The party account lists an unbilled work order but counts nothing for it.**
It is part of what has been agreed with that consultant and belongs on their
page, but adding it to spend would show the consultant owed twice over the
moment its bill exists.

## Credit notes: recording posts, applying does not

A credit note from a supplier or a consultant — a returned delivery, a line
billed twice, a discount agreed afterwards — is one document with two homes,
living in the Vendors section or the Consultants section according to whose
it is, exactly as their bills do.

**Recording is the posting.** Accounts payable down, the cost back out of
whichever account it went to. That is when what is owed changes, and it does
not wait for anybody to decide which bill the credit answers.

**Applying posts nothing.** Both documents are already in A/P; the
application only says which bill stops being chased. It does move
`creditedAmount` on the bill, which is deliberately *not* `amountPaid`: a
bill settled by a credit note was never paid, and a cash-flow report that
said otherwise would be lying.

**The bill's base relief moves with it.** The credit's own posting has
already debited A/P by its share, so applying it adds that share to the
bill's `baseRelieved`. Without this a payment settling the remainder would
relieve the whole document and leave payables with a debit balance — which
is exactly what the first run of the tests showed.

**Only within one currency.** Applying across currencies would need a rate
and would post a gain or loss; a document whose whole point is that it posts
nothing must not do that quietly. The credit is recorded in the bill's
currency instead.

**Voiding reverses the posting, and is refused while the credit is applied.**
A bill relying on a voided credit would be settled by nothing. Take it off
the bill first; the screen says so.

## The email log is searched by name, not by address

The log answered "what was sent" and not "what went to Reza Mae" — the only
identity on screen was an email address, and nobody thinks in addresses.

**The name is written at send time, not looked up.** `EmailLog.recipientName`
is filled from the document's party when the message is composed, for single
sends and bulk sends alike. Looking it up live would be less code, but
renaming a consultant would then rewrite every line of history about them,
and a log that changes is not a log. The rows already on file were filled in
by the migration from their own documents — work orders, purchase orders,
invoices, payment receipts and bookings — so the column is not blank for
everything that happened before it existed.

**Addresses are searched through a flattened copy.** Postgres cannot match
part of a string case-insensitively inside a `text[]`, so `recipientsText`
holds the to and cc addresses as one string, written beside the arrays it
comes from and never updated after. The To box searches it, which means it
searches cc as well — the column on screen shows both, and a search that
ignored half of what it displays would be the screen contradicting itself.

**The period filter bounds the company's day, not UTC's.** The When column is
stamped in the company's operating zone, so `periodInstantWhere` converts the
chosen days to instants through that zone. Reusing the ordinary
`periodWhere` would have compared a timestamp against UTC midnight, hiding
everything a Manila office sent after eight in the morning from "Today".

**The recipient box is `sentTo`, not `to`.** Every list screen in the app
already spends `from` and `to` on the period, and one parameter cannot mean
both a date and an address.

## One period dropdown, everywhere

Three screens asked the same question three ways: reports offered five
preset links under the form, party accounts offered their own five, and
list screens had a dropdown of four. So "This year" on one screen and "This
year" on another were not reliably the same dates — the sort of difference
nobody notices until two reports disagree.

**One list, one resolver.** Eleven named periods — All, Today, Yesterday,
This Week, This Month, This Year, This Year-to-Date, Last Week, Last Month,
Last Year, Last Year-to-Date — plus Custom dates, resolved in one place and
used by every screen that filters by date.

**A dropdown, not a row of links.** A link cannot show which period you are
on, so the preset row said nothing about where you were; three clicks later
you could not tell This month from Last month without reading the dates. The
dropdown sits first, before the dates, because that is the order the
question is asked in: name a period, or type your own.

**The year is the financial year.** The reports always followed the
company's `fiscalYearStartMonth` and still do. For a book starting in
January the two coincide; for one starting in April they do not, and its
accounts are drawn up to April.

**Year-to-date stops today; last year-to-date stops at the same point a
year earlier.** That is what makes them comparable, which is the only reason
to offer both. 29 February lands on the 28th rather than slipping into
March. "This Year" stays the full year, so the difference between it and
year-to-date is the months that have not happened yet.

**The control and the dates must agree.** The server renders the date boxes
from the period it resolved, so what is in them always belongs to the
dropdown above them; and typing in a date moves the dropdown to Custom,
because a date typed under "Last month" would otherwise be read and then
ignored. A report left alone opens on the financial year to date and the
dropdown says so, rather than saying "All" over a year-to-date report.

**"All" on a report means the first thing ever posted.** A profit and loss
needs two ends, and a floor date of 1900 is not a report anybody wants to
read, so the start comes from the books — one aggregate, asked only when
All is chosen. An empty set of books falls back to the financial year.

**A balance sheet takes the period's last day.** It is drawn at one moment
and has no start, so "Last Month" means as it stood at the end of last
month, and one As-of box replaces the two dates. A bookmarked `?asOf=` still
wins, because it is the more specific answer — unless a period was picked on
the screen, in which case the thing just clicked wins.

## The monthly P&L prints sideways

Every other report PDF is an upright page of two or three columns. This one
is a column per month, and a year of them does not fit down A4 — so it is
the one report set landscape, with the type wound down as the columns
multiply and a floor below which it stops shrinking.

**The figures are bare.** Thirteen columns of money only fit if they are
numbers, so "PHP" is said once in the subtitle rather than on every cell,
and negatives are bracketed in the accounting way. That is how a columnar
statement is set anyway.

**The built-in font cannot draw everything, and said nothing about it.** No
font is registered, so the PDFs are set in one of the fourteen standard
fonts — and a character outside their encoding is simply not drawn. A
part-month heading came out as "OCT 1OCT 20, 2026" with its en dash gone.
Report text now goes through `pdfSafe`, which turns typographic dashes,
quotes and ellipses into plain ones and marks anything else with a question
mark rather than leaving a hole. An account or customer written with a
curly apostrophe was losing it the same way.

This covers the report PDFs. The document PDFs — invoices, work orders,
receipts — are drawn by a different renderer and still have the gap.

## A task's "About" link opens the document

Every document the task board links to opened its own page except one: an
expense went to `/expenses?tab=bill`, the list. Clicking "Expense — Advance
payment" landed you among two hundred other bills with no indication which
one you had asked for. The expense got its own page earlier in this work;
this link had simply never been moved onto it.

Two more were broken in the same column and had not been noticed because
nothing reaches them often: `/bill-payments/:id` and `/payments/:id` are not
routes at all — a payment's screen is its edit screen — so both would have
404'd. All three now open the document.

**Which section owns an expense is a question about the party.** Fixing the
link exposed it: `DOCUMENT_SECTIONS` said every expense belonged to Vendors,
while the expense's own page has always asked whose bill it is. So a
Vendors-only bookkeeper was shown tasks on consultants' bills and would now
get a 404 on opening one, and a consultant's manager could not see a task on
a bill they are responsible for. Both the read rule and the rule on raising a
task now ask the vendor's kind, which is what the document itself does.

## Open tasks on the dashboard

The landing page showed what the business owed and was owed, and nothing
about what anybody had to do about it. The task board existed; you had to
remember to go and look at it.

**The figure is the link.** Other tiles make the label above the number a
link. Here the number is one too, because the number is what the eye lands
on and the thing you want to press.

**Counted with the board's own rule.** `visibleTaskWhere` decides both, so
the tile and the list it opens can never disagree about how many there are
— a count that said four over a list of three would make a reader distrust
both.

**It is the one tile that is not a section.** Every other is withheld
entirely from somebody whose sections do not cover it, because a zero would
be a claim about the business. A task is not a figure: the board already
hides tasks about documents the reader cannot open, and a task hung on
nothing belongs to everyone. So the tile shows for anybody — including
somebody with no sections at all, who still sees "Nothing to show yet" for
the figures, which is the honest pair of answers.

## Bills forwarded by email

Paperwork arrives as email more often than as a photograph. A bill forwarded
to a book's own address now turns up in the receipt inbox with its
attachments filed in Drive, ready to be recorded — and recording it is still
a deliberate act.

**The mailbox is read, not an inbound-mail supplier.** The alternative was
pointing MX records at Mailgun or Postmark and taking a webhook. Reading the
Google account that is already connected needs no DNS change, no third
party and no monthly bill, and `docs+anything@` already reaches `docs@`.
The cost is honest and was weighed: this app asked only for `gmail.send`
and said in as many words that a read scope granted speculatively would be a
poor trade. That still holds — which is why the wider scope is asked for
only when a book turns the inbox on, never at the first connection.

**`gmail.modify`, not `gmail.readonly`.** The poll labels what it has taken
`GAMIBOOK/Filed`, so the mailbox itself tells you what the app has seen.
`modify` cannot delete mail; that needs the full scope, which is not asked
for.

**The label is a courtesy; the unique index is the guarantee.** One message
is filed once because `(companyId, providerId)` says so. A label somebody
removes by hand, or a label call that failed, cannot produce a duplicate —
which is why failing to label is logged and otherwise ignored rather than
failing the pass.

**An address per book.** One login keeps several books and a forwarded bill
has to find the right one. Each book publishes its own plus-address, which
is a setting rather than a mailbox to create. Two books cannot share one:
that is refused at the point of saving, because whichever polled first would
win and the other would silently never see its post.

**Drive, at `drive.file`.** The bytes go from the mailbox to the company's
own Drive and are never written to this server — which is what was asked
for, and also means the file outlives the email and can be opened or shared
like anything else they own. `drive.file` is the narrow scope: the app can
only see files it created itself, so the rest of the Drive stays invisible
to it. The folder is remembered by id, so renaming or moving it by hand is
fine, and a folder somebody deletes is simply made again.

**Only bill-shaped attachments.** PDFs, and images over 10 kB. A forwarded
email carries a signature logo and sometimes a vCard, and filing those would
turn the Drive folder into noise within a week. A message whose attachments
were all furniture is still listed: a bill pasted into the body is a bill,
and "nothing attached" is a far better answer than silence.

**Recording goes through the ordinary expense screen.** The two buttons are
links to `/expenses/new`, carrying the subject as the description and the
Drive link as the file link. A bill that arrived by email is an ordinary
bill and should be coded and posted by the same screen as every other, with
the same rules — a bill still needs a vendor. Nothing is read off the
attachment, and the form says so.

**Crossing the row off happens after the posting, not inside it.** The inbox
is a queue of paperwork, not part of the ledger. A failure to mark a message
recorded is logged and the expense stands; rolling back a correctly posted
bill because a queue could not be tidied would be the wrong way round.

## Paying a consultant moved to their bills

"Pay work orders" was built when approving a work order posted it to
accounts payable. It does not any more: a work order is a commitment, the
bill is the payable, and the screen had been left settling the one kind of
document that is no longer the normal one.

**One screen for everything owed to a consultant.** It lists their bills and
— still — any work order raised under the earlier flow that is carrying a
balance, each row saying which it is. Those posted on approval and are
payable in their own right; dropping them would have left no way to settle
them in a run at all, for the sake of a tidier screen. A consultant owed on
both gets one payment, not two, which is the whole reason the two kinds
share a queue rather than a tab each.

**A work order that has become a bill is not listed.** Converting posts the
cost once, on the bill. Offering the work order as well would invite paying
the same work twice, which is why `postedOnApproval` is asked rather than
assumed.

**The old address redirects rather than 404s.** `/work-orders/pay` worked
yesterday and somebody has it bookmarked. Left alone it would not even have
given a clean 404: the path falls through to `/work-orders/[id]` and reads
as a missing work order, which explains nothing.

**The width went on the wrapper, not the input.** The amount box carried
`w-28` while `Input` carries `w-full` in its own base classes, and two width
utilities on one element are settled by stylesheet order rather than by
which was written last — so the box stretched across the Outstanding column
beside it. The same trap the company switcher documents.

## Importing a month of consultant bills

The expense importer, pointed at the other kind of document. Upload, map the
sheet's categories once, review, commit in resumable chunks — all of it the
same engine, and each row posts through the same `recordExpense` the manual
screen uses, so there is no faster path that could drift from the ledger's
own rules.

**Its own batch kind, not `EXPENSE`.** `CONSULTANT_BILL` is a new value on
`ImportBatchKind`. Reusing `EXPENSE` would have put a consultant's payables
in the Vendors section's list of recent imports and let a scope that holds
only Vendors open them, which is exactly the mismatch the section scoping
exists to prevent. It also keeps "import this again" warnings honest: the
same file hash means something different in each queue.

**A CONSULTANT column that cannot be left out.** It is required at the
upload, not row by row at the commit, because a sheet with no such column is
not a sheet of bills — a bill has to say who is owed. The expense import can
afford `NAME` to be optional: a paid expense with no vendor still balances.

**No "paid from" account.** The expense panel asks for one because every row
there posts as paid. A bill is owed; the money leaving is a separate decision
taken afterwards on Pay consultant bills, and the commit's success banner
says so rather than leaving somebody to wonder whether the cash moved.

**DUE DATE falls back to the consultant's terms.** The column is optional.
Where it is blank the date is the billed date plus the consultant's
`paymentTermsDays` — thirty where the consultant does not exist yet — and the
preview labels those rows "from terms" so a reader can see which dates the
sheet gave and which the system worked out. A due date before the billed date
is a warning, not a refusal: odd sheets happen, and A/P aging already treats
such a bill as due on day one.

**Creating consultants is off until ticked.** The expense import creates
vendors by default, because an expense with no vendor still posts and a
vendor is little more than a label on it. A consultant is a party the books
will keep paying, and a bill cannot post without one, so these rows are held
back with `code: "unknownConsultant"` — counted as ready, not as broken, with
every new name and its row count listed next to the box, because the common
reason not to tick it is a typo that would have made a second consultant.

## "Review payments" came back to the same screen

Reported from a real book: a consultant filtered down to two bills, both
ticked, and the review step landed back on the selection screen having done
nothing.

**The list was read twice, and the second read was capped.** The screen's
read is filtered — by consultant, by date — and the planner's read was not,
but both stopped at five hundred rows of each kind. In a book with more open
consultant bills than that, a row found under a filter was not necessarily in
the unfiltered five hundred, so the plan came back "nothing selected is still
outstanding" for a selection that was perfectly good. The cap had no `orderBy`
either, so which five hundred it was could change between page loads.

**A ticked row is now fetched by name.** `payableConsultantDocuments` takes
`only`, a list of `kind:id` pairs, and the cap does not apply to it. Browsing
is a different question from paying: the screen may reasonably show the oldest
five hundred, but a document somebody has selected has to be found whether or
not it was among them. The browse query is ordered oldest-first so what the
cap cuts is the far end rather than an arbitrary slice, and the screen says
when it has cut anything.

**The refusal is shown instead of swallowed.** The page planned inside
`.catch(() => null)`. A swallowed refusal here is worse than no refusal: the
browser goes to a new address, the same screen comes back, and the only honest
reading is that the page did not load — which is exactly how it was reported.
Anything the planner refuses is now an error banner, and anything that is not
a refusal is allowed to raise rather than being quietly turned into an empty
result.

## A payment run is posted in chunks

Reported from a real book: paying a year of consultant bills ended on the
app's own "something went wrong". It was not a fault in the posting — it was
the clock. Each payment is a transaction of its own (read the documents,
write the payment, post the journal, update every balance), and on a managed
database each of those steps is a round trip. Sixty consultants is comfortably
more than the sixty seconds a serverless function gets, and being killed told
the reader nothing about what had been paid.

**The run is a loop of chunks, like the imports.** `recordBulkPay` takes a
limit and a time budget, posts what it can, and says what is left; the screen
keeps calling until it is done and shows how far it has got. The chunking is
optional — without a run id the whole selection posts at once, as it always
did, which is what the unit tests and any other caller still do.

**A run id is what makes repeating a chunk safe.** Most resumability here is
free: a settled bill is no longer outstanding, so it drops out of the next
chunk's plan on its own. Part-payment is the exception — paying less than the
balance leaves the document on the list — so each payment is stamped with its
run, and a consultant already paid under that run is skipped. The id guards a
run, not a document: a deliberate second run finishes what a part-payment
started, which is how somebody settles the rest. Without it there is no second
call to be safe about, so the column stays null.

**The selection moved into the page rather than the URL.** The confirmation
was a page reached by GET with every ticked document named in the query
string. A request line runs out around sixteen kilobytes — a few hundred rows
— so a year of bills could not have been confirmed at all, whatever the
posting did. The selection is now state in the browser, the confirmation is a
request, and neither grows a URL.

**Amounts are keyed by document, not by position.** The old form matched the
`amount` boxes to the ticked rows by their order on screen, and an unticked
row left its box behind — so unticking one row shifted every amount below it
onto the wrong document. It was found while fixing the rest; it had no symptom
until somebody edited an amount and unticked a row in the same run.

## Copying a journal entry

A monthly accrual, an allocation that moves one number, a correction that is
the same six lines with one account changed: all of them were being typed out
again from scratch. Copy opens a new entry already filled in from an existing
one — and stops there. Nothing is posted until the usual button is pressed,
and the original is untouched whatever happens next.

**The copy is dated today, not the original's date.** A repeated entry almost
always belongs in the period you are in now, and a date silently inherited
from three months back is the kind of mistake that surfaces only when the
period will not close. The date box is right there for the exception.

**Any entry can be copied, automatic ones included.** The thing worth reusing
is usually the account coding, and an invoice's own posting is often the
clearest example of how something should be coded. What comes out is a plain
manual entry, not a second copy of the document.

**But two kinds of line cannot come across coded.** An account that has since
been deactivated is no longer on the list to pick from; and a control account
— A/R, A/P — has to name the customer or vendor it is for, because aging is
read from the ledger rather than from the document tables (SPEC §4.2), and
this form has no column for a party. Those lines keep their amount and their
wording and arrive with the account cleared, listed in a warning that says
which they were and why. The alternative was letting the server refuse the
entry after the fact, which explains the same thing one step too late.

**Nothing in the ledger records that one entry was copied from another.** A
copy has no relationship to its source: it is not a correction, not a
reversal, and tying them together in the books would imply it was. The audit
log notes it, which is where "who drafted this from what" belongs.

## Cash counted on its own in the balance sheet

Six bank accounts, and the first question anybody asks a balance sheet — how
much money is actually there — could only be answered by adding them up in
your head. Current assets now lead with a Cash block and its own total,
followed by the rest, then the group total as before.

**Only accounts typed as cash count.** Undeposited funds are money received
and not yet banked: real, genuinely a current asset, and deliberately left
out. A cash total that included them would not tie to any bank statement,
which is the one thing this subtotal is for.

**It is a presentation split and nothing else.** `assets.current.rows` and
`.total` are still the whole group; `cash` and `other` are the same rows
divided in two. Everything that reads the balance sheet for its figures — the
balance check above all — is untouched by it, and a test asserts the two
halves add back to the whole.

**The remainder is named too.** Without an "Other current assets" heading, the
accounts after "Total cash" read as though they were still part of cash. The
subtotal was worth nothing if the lines under it were ambiguous.

**Cash leads rather than keeping code order.** The alternative was a subtotal
line left wherever the account codes happened to put it, which works until a
non-cash account sorts between two cash ones and the subtotal lands in the
middle of a list.

## Importing a month of sales receipts

The same importer again, pointed at income. Upload, map the sheet's
categories once, review, commit in resumable chunks — the engine the work
order, expense and consultant bill imports share, with a `SALES_RECEIPT`
batch kind of its own for the reasons the consultant bill kind has one.

A sales receipt here means a sale that was paid on the spot: nothing was
invoiced first, nothing ever sat in receivables, and the money arrived the
same day. That is what the books were being asked to record.

**Each row becomes an invoice and the payment that settles it, not a journal
entry.** Crediting income and debiting cash would be a correct posting and
the wrong record. The sale would have no document number, could not be shown
to the customer who paid, and — the thing that decides it — would not appear
in Sales by customer, which reads the invoice tables and not the ledger
(SPEC §12.8). So each row is created as a draft, issued through the same
`issueInvoice` the manual screen uses, and settled through the same
`recordPayment`. It costs three writes per row instead of one and makes a
receipt a document like any other sale.

**Dated and due the same day.** The invoice is issued and paid before the row
is finished, so it never shows as receivable and never reaches an aging
report. There is no DUE DATE column, because there is nothing to fall due.

**Where the money went is asked once for the file, and per row where the
sheet says.** An all-cash month needs one answer, and the review screen asks
for it exactly as the expense import asks what each row was paid from — from
cash and undeposited funds, what the manual "Receive payment" screen offers,
starting on the first account with "cash" in its name. A month where some
takings were banked and some stayed in the drawer needs to say so row by row,
which is what the optional `DEPOSITED TO` column is for. Its words are mapped
to accounts exactly as the income categories are, and remembered the same way,
because "Bank" means something specific in one book and nothing in general.

**A blank cell falls back, and the fallback is asked for only when something
will fall back on it.** That is what keeps a sheet without the column working
as it always did, and it is why the screen hides the file-wide select when
every row answers for itself. The commit refuses the whole file — not the row
— when a row would fall back on an answer nobody gave, because that is a
question about the file, and discovering it on row one of four hundred is no
better than discovering it now.

**Each column is matched against only the accounts that can answer it.**
Income accounts for what was sold, cash and undeposited funds for where the
money went. Matching against the whole chart was the first version and it was
wrong: a sheet whose ACCOUNT column said "Operating Bank Account" would have
credited the sale to the bank, a posting that balances and is nonsense. A word
that names a real account of the wrong kind now reads as a question to answer
rather than a posting to make, and the message says which kind is wanted.

**Creating customers is on by default — the opposite of the consultant bill
import.** A consultant is a party the books will keep paying, so inventing
one is a deliberate act. A customer who paid cash and walked out is a fact
about one sale. The new names and their row counts are still listed beside
the box so a typo that would make a second customer can be caught, and
unticking it holds exactly those rows back with `code: "unknownCustomer"` —
counted as ready, not as broken. A *blank* customer cell is a refusal either
way: there is nothing to create it from, and an invoice has to say whose it
is.

**A failure halfway through a row is cleaned up as far as it honestly can
be.** Three writes means there is a middle to fail in. A draft that was never
issued posted nothing and is nobody's record, so it is deleted rather than
left in the invoice list looking like unfinished work. One that was issued
and then could not be paid stays: it is a posted accounting record and is
voided deliberately, not swept away by an importer — and the row says in so
many words that the sale is sitting unpaid, so somebody can go and settle it.

**Everything posts in the book's own currency.** The sheet has no currency
column, and an amount written on a receipt somebody handed over is in the
money that was handed over. So the invoice and the payment are both the
company's base currency at a rate of one, even where the matched customer's
own `defaultCurrency` is something else — which is a real possibility and the
right answer anyway, because a foreign-currency sale paid in cash needs a
rate the spreadsheet does not carry. A customer who pays in another currency
is invoiced on the normal screen.

**A smaller chunk than the other imports.** `COMMIT_CHUNK` is 25 rather than
60, because a row here is three postings rather than one. The time budget is
the real limit either way; the count is only the ceiling on a fast day.

## Parent and sub-accounts

`SPEC.md` §4.1 has carried a nullable `parentId` since the first draft — "for
sub-accounts (one level of nesting is enough)" — and nothing had ever read it.
Six payroll accounts in a row on a P&L, with the reader adding them up in their
head, is what it was for. It is now wired through the chart of accounts, every
account dropdown, and the P&L — monthly column view included — the balance
sheet and the trial balance, on screen and in both exports of each.

**A parent keeps its own balance and stays postable.** The alternative — a
parent that is only a heading — was the first thing considered and rejected,
because it means an account that has been posted to cannot be made a parent at
all, and that is exactly the account somebody wants to split up. "Payroll" with
four years of postings is the reason the sub-accounts are wanted in the first
place. So the reports print the parent's own line, then its sub-accounts, then
a roll-up — `Total 6900 Payroll`, its own figure plus its children's. Three
kinds of line, all labelled, none of them guessed at. The roll-up is placed by
the shared helper rather than by each renderer, because the first cut let every
renderer emit it beside the parent's own line and it came out *above* the
sub-accounts it covered, which reads as a mistake in all four reports at once.

**One level, and the rules exist to keep a subtotal honest.** A parent must
have no parent of its own, and an account that already has children cannot be
given one. Two levels doubles every question — which subtotal does a grandchild
belong to — for a shape almost nobody keeps by hand.

**A sub-account is filed with its parent: it takes the parent's type and
subtype.** A Cost of Sales account nested under an Expense parent would land in
the Expenses subtotal and the Cost of Sales total at once, and the two would
disagree. So picking a parent sets those two fields rather than arguing with
them, on the add form and on the edit screen alike — the selects are simply
overruled. Read from the other end, the same rule means moving a parent moves
its children: re-filing `6900 Payroll` into Cost of Sales takes `6910 Teachers`
with it, in one transaction, and a type change is refused when a *child* has
postings even if the parent itself has none (`typeLockedChildren`). A parent in
one section with its children in another is a report that does not add up.

**Nothing in the ledger moves, and no total changes.** A parent is a reporting
relationship: every posting still names one account by id, `postJournalEntry`
is untouched, and the report libraries still return flat lists and still total
them the same way. The section totals, `Total assets`, the trial balance totals
and the balance check are byte-identical to what they were before. All that is
new is the ordering and one extra, clearly labelled line — which is why the
tests assert the section total next to every roll-up they check.

**A child whose parent is missing from the list is shown, not dropped.** Report
sections are filtered — zero rows are hidden unless asked for, and cash is
split out of current assets — so a child can find itself in a list its parent is
not in. `treeOrder` puts it at the top level instead of losing it. A report that
quietly drops an account because of how it was grouped is far worse than one
that fails to indent it.

**The trial balance nets its roll-up onto one side.** A parent holding 100
debit with a child holding 40 credit prints as 60 debit, not "100 debit and 40
credit" on one subtotal line. A trial balance states each account on one side,
and a subtotal that states both at once reads as two accounts. Tree order is
applied inside each account type, not across the whole table, so assets still
come before liabilities before equity, income and expenses.

**The dropdowns qualify the name instead of indenting it.** The lists an
account is picked from are flat and often filtered, so indentation has nothing
to hang on; `Payroll:Teachers` is what tells somebody that `6910 Teachers` is
payroll and not an unrelated account that happens to sort there. One
`withParentNames` call sits after each account query that feeds a picker, and
it makes no query at all in a book that uses no sub-accounts. Three places are
deliberately left alone: the chart of accounts, which indents properly; the
report renderers, which have their own tree; and the import template reference
tabs, where the names are what the importer matches a spreadsheet cell
against, so a `Parent:` prefix would stop a sheet from importing.

**The edit screen never silently un-files an account.** If the parent is
deactivated it is still listed on that one child's select, because a select
that omits its current value saves something different from what it shows. And
when an account has children of its own the select is disabled — with a hidden
field carrying the current value, since a disabled select submits nothing and
an empty `parentId` would read as "clear the parent".

## Gross profit sits under cost of sales

The P&L laid every section out in one pass and then printed gross profit,
operating income and net income underneath the lot, so gross profit appeared
*after* the expenses. It is not gross profit there: the number was right, the
place was wrong, and a reader working down the page met the expenses before the
line that is supposed to close the trade above them.

The statement now reads in its proper order on both views — income, cost of
sales, **gross profit**, expenses, **operating income**, other income and other
expense, **net income** — on screen, in CSV and in PDF, which are four
renderings built separately and so had the same mistake four times. Each one
now asks for its sections by name and places the summary lines between them,
rather than mapping the list and sweeping the subtotals to the bottom.

Operating income also now appears on screen, which it never had: the figure was
computed, exported in the CSV and printed in the PDF, but the page skipped
straight from the expenses to gross profit. The e2e asserts the order of the
labels on both views, because this is exactly the kind of thing that reads fine
in a diff and wrong on the page.

## Reports go out by email on a schedule; documents still do not

A book's owner should not have to remember to export a profit and loss on the
first of the month. So a schedule now does it: a named set of reports, a
period, a cadence and a list of addresses, mailed from the books.

This is the **only** scheduled job in the application that sends mail outside
the company, and the distinction it rests on is worth writing down. A document
is a demand — an invoice or a work order says what somebody owes and starts a
clock — and a timer must never create one of those, which is why the drain and
reminder jobs were taken back out and why the module comment on the scheduler
used to say that nothing there emails anyone. That comment is now wrong as
written, so it has been rewritten rather than quietly left to rot: reports are
mailed, documents are not. A report restates what the books already say, it
creates no obligation, and it cannot be a second copy of something a customer
has already received.

**The recipients are typed by hand and printed back in full.** Any address,
with no requirement that it belong to a customer or a user — a client, their
accountant, a bank. The screen never summarises the list as "3 recipients" and
never hides it behind a link, and the audit entry records the addresses too,
because who a report was set to go to is exactly what somebody will want to
know in six months.

**The period is per schedule, from the same list the report screens offer.**
"Last Month" in a scheduled email and "Last Month" on screen resolve through
one function against one financial year, so the two cannot disagree. How often
it sends and what it covers are separate choices: a weekly email of the
year-to-date is a perfectly reasonable thing to want.

**`nextRunDate` advances even when the send fails.** Mailing a client the same
statement twice is worse than not mailing it at all. A failure is recorded
against the schedule with its reason, where somebody can read it and send the
copy by hand with the "Send now" button. The same reasoning covers a schedule
that has been dormant for months: only the most recent date is sent, and the
ones in between are recorded as skipped, rather than posting a client five
statements in one morning.

**Idempotency is the unique row on (schedule, date), claimed before a single
PDF is rendered.** The claim and the advance happen in one transaction, as they
do for recurring invoices; a concurrent run loses the race and does nothing.
The claim is written as `FAILED` with a reason and updated afterwards, so a
crash between claiming and sending reads as a failure rather than as a success
or as nothing at all.

**The layouts moved into `lib/reports/documents.ts`.** The gross-profit bug
above existed in four copies because four renderers each built the statement
themselves. A scheduled email would have been a fifth. One builder per report
now returns the PDF and the figures worth saying out loud, and the export
buttons call it too, so the attachment on an email and the file behind the
button cannot drift.

**The figures are in the body as well as the attachment.** A PDF nobody opens
on a phone is a report nobody read, so net income, total assets and the total
overdue are written into the plain-text message.

**A/P aging gained the exports it never had, and they respect sections.** Which
side of payables a viewer sees is decided by their sections rather than by a
dropdown, and an export route that forgot the filter would hand a
consultants-only user the whole ledger. That rule now lives once, in
`lib/payables/aging-access.ts`, shared by the page, the CSV and the PDF. A
filtered aging prints no tie-out note at all rather than a reassuring one: it
is a subset of the control account by design, so the check was never run, and
silence is honest where a false all-clear is not.

## The contact form posts, and the lead is saved before any email is tried

The form on the public site used to set `window.location` to a `mailto:` URL
with the message composed. That was a deliberate first step — nothing to
maintain, nothing to leak — and the cost turned out to be the thing the site is
for. It needs a mail client configured, it drops the visitor into a
half-written email in another application, and the enquiry only ever existed if
they pressed send in there. People closed the tab instead.

**The row is written before any mail is attempted, and that order is the whole
design.** A lead that depends on a mailbox working at both ends is a lead that
can be lost silently, and a sales enquiry is the one thing in this application
that must never disappear. The two emails — the notification to the practice
and the acknowledgement to the visitor — are a convenience on top of a record
that already exists. When one fails, the reason is stored on the enquiry and
the screen offers to try again.

**The confirmation only promises what actually happened.** The thank-you says a
copy is on its way to the visitor's inbox when the acknowledgement really went,
and says nothing about it when no mailbox was connected. A promise of an email
that was never sent leaves somebody waiting for a confirmation instead of
writing again, which is worse than saying less.

**Mail is attempted in the request, not after it.** A serverless invocation can
be frozen the moment its response is returned, so a promise nobody awaited is a
promise that may never finish. A few hundred milliseconds of the visitor's time
buys an acknowledgement that actually arrives.

**Which mailbox answers is deliberately narrow.** Every send in this
application belongs to a company, because every mailbox does, and a website
enquiry belongs to none of them. So: `ENQUIRY_FROM_COMPANY_ID` if it is set,
otherwise the company whose connected mailbox *is* the contact address on the
site. There is no third rule — falling back to "any book with a mailbox" would
answer a stranger's sales enquiry from a client's own address.

**It is an unauthenticated write, so it is treated as hostile.** Lengths are
capped, a carriage return in a name or an address is refused outright as header
injection, a hidden field catches the simplest bots and is answered as though
it worked, and both the single source (5/hour) and the form as a whole
(60/hour) are rate limited against the same Postgres window the login uses. The
visitor's address is stored as a salted hash, because spotting a flood does not
require keeping an address around.

**Who may read the leads is an allow-list in the environment, not a role.**
`ENQUIRY_ADMIN_EMAILS`. Roles belong to a book; these leads belong to the
practice that runs the website, and an owner of some future subscriber's
company has no business reading them — which is exactly what gating on "is an
owner" would have allowed. Unset means nobody, so forgetting to configure it
closes the screen rather than opening it, and anyone not on the list gets a 404
rather than a refusal: there is no reason for a subscriber to learn the screen
exists.

## Quick actions, and the two screens the menu needed

The six things people come here to do — record a bill, a direct expense, a bill
payment, an invoice, a sales receipt, a customer payment — are now one menu next
to Dashboard, ahead of the sections. Every one of them is still reachable
through its own section's menu: this group is a shortcut, not a second set of
screens, and each entry carries exactly the check the page it opens already
enforces, down to Record bill payment being hidden from anyone who is not an
owner or a bookkeeper because the payment screen refuses them anyway.

Two of the six had nowhere honest to point, and a menu entry that leads nowhere
useful is worse than no entry at all.

**A sales receipt can now be typed in, one at a time.** Until now a sale paid on
the spot could only arrive through the spreadsheet import, which is the right
tool for a month of them and the wrong one for the sale that just happened at
the counter. The posting is not reimplemented: it was lifted out of the
importer's commit loop into `recordSalesReceipt`, and the importer now calls it
row by row. A receipt typed into the form and a receipt imported from a sheet
leave identical records behind, because they are the same three writes — an
invoice issued and the payment that settles it, both dated the day of the sale,
so it is never receivable and never appears in an aging report.

**That function checks what the ledger cannot see.** The customer and the
currency go straight onto the invoice row without the posting layer ever looking
at them, so both are proved before anything is written: a customer from another
company is refused outright, and so is any currency but the book's own, because
a receipt posts at a rate of 1 and that is only true in base currency. A sale in
another currency is an invoice and a payment, where the rate on the day can be
stated. The accounts are left to `postJournalEntry`, which owns that check and
refuses an account that is not this company's or is inactive.

**A failed receipt says which of the three writes got through.** A draft that
never got a number posted nothing and is nobody's record, so it is deleted. One
that was issued stays — a posted invoice is an accounting record, voided
deliberately and not swept away — and the error says it is sitting unpaid,
carrying the invoice's id so the caller can point at it.

**A customer payment can now be recorded without opening an invoice first.** It
was only ever on the invoice's own page, which is the wrong place for the
transfer that settles four of them. The form on the payments list mirrors the
one on bill payments: pick who paid, see what is open, apply across the lines.
Two differences, both because money in is not money out. The amount received is
typed rather than summed from the lines, because a customer can pay more than
they owe and what is left is a credit on account — which is also why the form
appears even when nothing is outstanding, where bill payments offers a payee
with nothing owing a dead end. And a customer with invoices in more than one
currency is warned rather than refused on submit, since a payment settles one
currency at a time.

## An expense is coded to the whole chart, not only the expense accounts

The field was called "Expense account" and offered the 5000s and 6000s. It is
called "Account" now and offers the whole chart of accounts, grouped.

Half of what a business pays for is not an expense. Equipment and deposits are
assets, a loan repayment settles a liability, an owner taking money out is
equity. Offering only the expense accounts did not stop any of those being
recorded — it forced them into the profit and loss, where they overstate the
month's costs and understate what the business owns. A bookkeeper knows which
account a purchase belongs in; the form's job is to let them say so.

**Two accounts are held back, and only two.** A/R and A/P are control accounts
whose balances *are* the aging reports (SPEC §4.2), so every movement in them
has to come from the document that caused it. Paying a bill is a bill payment,
not an expense coded to A/P — coded that way the ledger would show the vendor
paid while the bill still said unpaid, and nothing would say which was right.
Every other system account stays on offer, including sales tax payable and
undeposited funds, because those are ordinary places for money to land.

**Grouped, with expenses first.** One flat list in code order would have buried
the accounts most of these actually use under the balance sheet, and made the
first option — the one the form lands on when nothing else chooses — the
operating bank account. The groups are an `optgroup` each, so the browser
renders a heading nobody can select and it stays obvious that a purchase coded
under Assets is not an expense.

**One rule, one place.** `codingAccounts()` is what every screen that codes a
payable asks: recording an expense or a bill, correcting one, a consultant's
bill, a recurring template, a receipt from the inbox, and the account a vendor
credit reverses. They were six copies of the same query before, and six copies
is how the credit ends up unable to name the account its bill was coded to.

## Every figure on a statement is a link to the lines behind it

The profit and loss, the P&L by month and the balance sheet print their amounts
as links. Clicking one lands on the postings that figure is made of, over the
period that figure was struck for.

**The period travels with the figure, not with the screen.** The August column
of a monthly P&L drills into August; the comparison column drills into the prior
period; a balance sheet figure drills into everything posted up to the as-of
date, with no start date at all, because that is what a balance is. A link that
carried the report's whole range would state a different number than the one
that was clicked, which is worse than no link.

**One account goes to the account screen, several go to transaction detail.**
`/reports/account/[id]` can show a running balance because there is one balance
to run. A total — Total income, Total expenses, gross profit, a sub-account
roll-up — is several accounts, so it goes to `/reports/transactions`, which
carries the account ids and the figure's name in the URL and groups the lines by
account with each account's own subtotal. Both are shareable and both let the
period be changed without losing what is being looked at.

**The subtotals come from the ledger, not from the rows on screen.** A long
period is capped at a thousand lines so the page stays a page. Totals added from
the surviving rows would disagree with the report the link was opened from, so
the figures are grouped in SQL over every line in the period and the cap only
decides how many are printed; the page says so when it has truncated.

**A mixed set is totalled, not netted.** Add the figures of several expense
accounts and you have total expenses. Add income and expense accounts the same
way and you have income *plus* costs, which is a number on no statement. When
the accounts behind a figure do not share a normal side, the debit and credit
columns are totalled and no net is claimed.

**A figure with no accounts behind it is not a link.** Retained earnings is
computed from prior years rather than posted, and total equity and total
liabilities and equity include it, so there is nothing honest for them to show.
Net income on the balance sheet links to the profit and loss for the fiscal year
to date instead, which is where that figure comes from.

## The trial balance drills too, and the payee default is the whole chart

Two follow-ons from the two changes above, both for the same reason: a rule
that holds on three screens out of four is not a rule, it is a trap on the
fourth.

**The trial balance.** It is the first screen a figure gets questioned on, so
every figure on it now leads to the lines behind it over the period in the
controls — an account's debit or credit to that account, a sub-account roll-up
to the parent and its children together, and the report total to every account
on it. The report total lands on a page that totals the two columns rather than
netting them, which is what a trial balance is: debits against credits, both
stated, agreeing or not.

**A payee's default account.** "Default expense account" offered the 5000s and
6000s; it is "Default account" now and offers the whole grouped chart, the same
list the bill itself offers. A vendor you buy equipment from defaults to the
asset account instead of being corrected on every bill.

**Where that default is not offered, it is dropped rather than shown wrong.**
Purchase order and work order lines are deliberately expenses and assets — they
are the things you buy — so a payee whose default is a liability or equity
account would hand those selects a value they do not hold, which a browser
resolves by silently showing its first option instead. Those two screens check
the default is in the list before using it, and fall back to the first expense
account when it is not.

## A bill or expense is split across accounts by lines

The form had one account and one amount. It has a line editor now — description,
account, amount, with the total added up at the foot — and the lines are the
record: the expense's amount is their sum and the account on its header is the
first line's.

The invoice from the hardware store has materials on it and a delivery charge.
On one line it is coded wrongly on purpose; as two documents it is one invoice
number entered twice, which is how a bill ends up paid twice. Neither is a
bookkeeping problem the books can detect afterwards, so the form had to stop
causing it.

**One debit per line, one credit for what is owed.** The ledger shows the split
rather than a figure somebody has to open the document to understand. Each
line is converted to the base currency on its own and the credit is the sum of
those, rather than the total being converted once and the lines rounded to fit:
the second way leaves a foreign-currency bill out by a cent and the posting is
refused outright by the balance guard.

**Both shapes stay callable.** `recordExpense` still takes a single account and
amount, because an import row, a recurring template, a receipt from the inbox
and a credit note each describe one cost on one account, and wrapping that in
an array would be ceremony. Anything that passes the old shape gets exactly one
line, and the migration wrote one for every expense already in the books — so
no reader has to handle an expense without lines.

**Amounts, not quantities and rates.** A bill states amounts. The unit counts
behind them belong on a purchase order, which already has them, and carrying
quantity × rate onto the bill would mean a typist re-deriving numbers the
supplier already added up.

**A received order keeps its coding.** A purchase order's lines each become a
bill line on the account they were ordered under, and a work order's do the
same — the work order already posted that way, but its bill said one account.
Receiving an order coded to several accounts no longer asks which one to pick;
naming one is still possible, for an invoice that arrives coded differently
from the order.

**A correction replaces the lines outright.** Merging the two sets would leave
the expense holding lines nobody typed, adding up to something other than its
total. The posting is amended the same way it always was: reversed and
rewritten. While fixing that up, the document screen was made to show the
posting that stands rather than the oldest one — a corrected bill had been
showing the entry it was corrected away from.

## The expense form stopped asking for a currency

Two boxes — currency and exchange rate — sat on every expense, bill and
consultant bill, and were set to the company's own currency on all but a
handful. They are gone from the form. An expense records in the company's base
currency, which is what it almost always was.

**What was recorded in another currency stays in it.** The pair rides along as
hidden fields carrying the expense's own currency and rate, so correcting an
old foreign-currency bill cannot quietly re-post it in the base one and change
what it cost. The form says so above the lines rather than leaving a typist to
notice the total is in dollars.

**A foreign bill now needs a journal entry.** That is the cost of this, and it
is deliberate: the posting service still takes a currency and a rate, and
imports, recurring templates and conversions still pass them, so nothing in
the ledger lost the ability — only this form stopped asking a question it was
answering with the same value every time.

The line editor's description column is the widest of the three now. It is the
one somebody types a sentence into; the account is a picker and the amount is
a dozen characters.

## A sales receipt is lines too, and the editor is one component

The receipt form asked for one description, one amount and one income account.
It has the same line editor the bill and the direct expense use — description,
account, amount, with the total added up at the foot — because a day's takings
is classes and merchandise, and a counter sale is often the service plus the
part fitted. One receipt, a line each.

**The editor moved out of the expenses folder.** It is `CodingLineEditor` in
`components/` now, and the `line-<n>-…` fields it submits are read in one place
by `accountLinesFromForm`. Three forms using two copies of the same editor is
how one of them quietly stops trimming blank rows.

**The whole chart, income first.** `codingAccounts()` takes what is being
coded: a purchase leads with expenses, a sale with income, and both offer
everything else underneath. A receipt line is usually a sale, but money taken
for a locker deposit is owed back rather than earned, and coding it to income
overstates the month and leaves nothing on the balance sheet to return.

**The invoice form still offers income accounts only.** It was not asked about
and a receipt is the screen where the odd line turns up; the two can be brought
together later if the same thing happens on invoices.

**The total is the lines' sum, everywhere it matters.** The invoice it becomes,
the payment that settles it and the audit summary all read that sum rather than
a typed figure, so a receipt cannot be settled for an amount its lines disagree
with. Every line is checked — an amount over zero, a description, an account in
this company — before the invoice is created, because a half-made receipt is a
worse answer than a refusal.

## A customer's account has two faces, same as a vendor's

**The customer page opens on Transactions.** It had only ever shown the fields
that describe somebody, which is not why anyone clicks a name — "what have we
invoiced them and what do they still owe" is. The vendor page has answered
that since §6 and the customer page now answers it the same way: the same
tabs, the same period filter, the same export, the tab in the address so a
customer's account can be linked to and a save comes back where it was made.

**A separate query, not a flag on the vendor one.** `customerTransactions` is
its own function in `lib/parties/customer-transactions.ts`. The two read
different tables under different rules — a bill is payable the moment it is
recorded, an invoice is receivable only once it is issued — and one function
serving both would be a column of branches with two meanings each.

**A draft invoice is listed and counted at nothing.** It has no number, it has
not been sent, and none of it is posted; counting it would show a customer
owing money nobody has asked them for. A sales order is listed and never
counted at all, whatever its state, because it posts nothing and the invoice
it becomes is what lands in receivables — counting both would bill the
customer twice.

**Only the words are a prop.** `PartyTransactionsCopy` carries the three
figures' labels and the empty-state wording; none of the arithmetic is
parameterised. A vendor bills us and a customer is billed, so "Total billed"
over a customer's invoices is a screen somebody has to stop and translate —
but a second copy of the table is a second place for the totals to drift.

**The back button says where it goes.** "All customers" read like a filter on
the page you were already on. It is "← Back to all customers list" now, on
customers, vendors and consultants alike, so the three screens read the same.

## Sales receipts have a list of their own

**The section opens on what is in it.** Customers → Sales receipts opened a
blank form, which answers a question nobody asked on the way in. It is a list
now, with "New sales receipt" as a button where every other list keeps its
new. The quick action still goes straight to the form, which is what a quick
action is for.

**A flag on the invoice, not a reading of its terms.** A receipt is posted as
an invoice and the payment that settled it, and nothing on the row said which
invoices those were. `isSalesReceipt` is set by `recordSalesReceipt` — the one
path the form and the importer both go through — and backfilled onto the
receipts already in the books from the `Paid on receipt` terms. The terms text
is still written, because it is what the document says to the customer; it is
simply no longer what the list reads, so an invoice given those terms by hand
is not mistaken for a receipt.

**The row opens the invoice.** There is one document, not two. A separate
receipt page would be a second thing to keep in step with the first, and the
invoice page already shows the lines, the total and the payment.

**Receipts stay in the Invoices list too.** A receipt is an issued, paid
invoice and the receivables story is unchanged; the new screen is a narrower
view of the same documents, not a relocation. A document you could find
yesterday is still where you looked.

## A receipt is corrected the way a bill is

**The Edit button is always there unless the document is void.** It used to
disappear the moment a payment was applied, which told nobody anything. A
bill's button stays and the edit screen explains that the payment has to be
reversed first; an invoice's does the same now. A button that silently is not
there is a worse answer than a sentence.

**A receipt has its own editor.** The invoice editor refuses outright once
cash is sitting on a document, and rightly — letting the amount move under a
payment would leave the sale and the money that settled it disagreeing with
nothing on either screen saying so. A receipt is the one document where that
is not an error but the whole shape of it, so `updateSalesReceipt` does the
three steps in the only order that works: the payment comes off, the sale is
reposted, the payment goes back on.

**Nothing is deleted and the number is kept.** Each original entry stays
beside its reversal, and the invoice number survives the correction — the
same trail `amendPosting` leaves on a corrected bill. The reversal is dated
back to the day being undone and the correction to the day it now reads, so
neither period is quietly rewritten.

**Checked before anything is undone.** The lines, the customer, the accounts
and the currency are all proved before the first reversal, because a
correction that fails halfway would leave the sale posted and the cash
reversed. If the second half fails anyway, the error says which — sitting
unpaid either way, but for different reasons.

## The sales side offers the whole chart too

**Five screens, not two.** The invoice form was the one asked about, but a
sales order becomes an invoice, a recurring template produces one, and the
receipt importer writes one — so widening the invoice alone would have left
four screens refusing what the fifth accepts. All five now call
`codingAccounts(companyId, "SALE")`: the whole chart bar the control
accounts, income first.

**The importer agreed with the form or it was a second rule.** The sheet's
ACCOUNT column matched income accounts only, so a receipt typed in could take
a deposit line and the same receipt uploaded could not. `isCodeable` is now
the one rule both go by, and the downloadable template lists what the import
will actually accept. A/R and A/P stay out of reach of both: their balances
are the aging reports, and every movement in them has to come from the
document that caused it.

**The purchase side was grouped, not widened.** `DocumentLineEditor` takes
groups now, so work orders and purchase orders show the Expenses/Assets
headings — but their list is unchanged. Ordering fuel is an expense and
ordering a laptop is an asset; ordering a dividend is not a thing.

**`groupAccounts` exists for exactly that.** `codingAccounts` queries and
groups; `groupAccounts` groups a list somebody has already narrowed. One
labelling and one order, so no screen invents its own.

## An invoice's actions sit where a bill's do

**The Actions card is gone.** Edit and Void are a row under the heading now,
on the right, exactly as the expense page has them — back link and payee on
the left, the two things you do to the document on the right. A panel in the
bottom-right corner put them below the fold on a long invoice and in a
different place on every screen.

**Void asks on the page, not in a sidebar.** It was a date box and a red
button sitting permanently in the corner, which is a destructive action
always one click away. It is a link now, the same `?void=1` an expense uses,
and the confirmation says what the reversal will do and what it will not
touch before offering the date.

**A draft keeps its two answers in the same row.** Issue and Discard are what
a draft is for, so they lead it; Edit follows. Delete stays a link at the end
where it is allowed at all, because it is the only door it has.

## Classes: a second dimension, optional everywhere

A class says *which part of the business* a line belongs to — a branch, a
property, a project — and the Profit & Loss by class puts one column against
each of them.

**The chart of accounts was the wrong place to answer it.** The alternative
was "Rent — Cebu" and "Rent — Manila" as separate accounts, which stops being
a chart of accounts the moment a third branch opens and makes every report
built on it wrong. An account says what the money was; a class says whose
part of the business it was. Two questions, two fields.

**Optional means a book that has none sees none.** Not a field defaulting to
blank — no field. Every form asks for `activeClasses(companyId)` and renders
the column only when the list comes back non-empty, so a book that has never
opened a class is exactly the book it was before the column existed: no
header, no picker, nothing to tab past. `noClasses` on the report is the same
fact, which is why the report page offers to create one rather than showing an
empty table.

**The total ties to the ordinary P&L, to the cent, always.** Everything coded
to no class is counted under an Unclassified column rather than dropped. That
column is the point of the report as much as the class columns are — it is how
you find what has not been coded yet — and a class report that quietly omitted
it would tie to nothing. The Total column is the sum of the class columns and
Unclassified, and every line in the period lands in exactly one of them.

**One side of the entry, never both.** The document's own lines carry the
class — an invoice's income line, a bill's expense debit. The cash, A/R and
A/P side that balances them carries none: a receivable belongs to a customer,
not to a branch, and a class on both sides would make the class columns of a
P&L net to nothing. Sales tax is the same case: it is a liability owed to the
bureau, so it stays unclassified however the lines that generated it were
coded.

**A reversal carries the class it is undoing.** Without that, correcting a
misclassified bill leaves the original figure in the wrong class for good and
puts its undoing in Unclassified — two wrong columns from one fix. The same
reasoning puts it on a reclassification: moving an amount between accounts
does not change which branch spent it, so both sides carry the original's.

**Flat, with no sub-classes.** A hierarchy buys a roll-up that a flat list
plus a report already gives, and costs a parent field, a cycle check, a depth
limit and a second way for totals to disagree with themselves.

**Retired, never deleted.** A class that has been coded to is part of what the
books say. Retiring takes it off every picker and leaves the history and the
report column exactly as they were; deleting would silently move every line to
Unclassified. A document already coded to a retired class still offers it while
that document is open, so a correction cannot quietly drop it.

**The columns are what the period earns.** A class nobody coded to in the
dates on screen gets no column — a retired branch should not widen every
month's report with zeros — and it reappears the moment the dates include
something it was coded to.

**Every figure drills.** A class column's amount opens that class's share of
those accounts over the report's dates, through `classDrill` and a `class=`
filter on transaction detail; `class=none` is the Unclassified column, which is
a filter in its own right rather than the absence of one. A figure you cannot
open is a figure people stop trusting.

**The recurring templates carry it too.** A monthly retainer or a rent bill is
the same document on a schedule, and a template with no class would have put
every recurring figure in a classified book into Unclassified — precisely the
figure a class report is asked about. The invoice template carries one per
line, as an invoice does; the bill template carries one on its header, because
it has no lines at all — it writes one cost on one account, and the class
belongs with that account.

**`readExpenseLines` takes the header's class, not just the header's account.**
Several callers describe one cost with an account and an amount rather than an
array — the bill scheduler, the importers, the receipt inbox — and the one line
it builds for them now takes a class the same way it takes the account. One
place, so none of those callers grows its own version. A caller that passes
`lines` is describing the lines, and those carry their own.

**A template's class is visible without opening a form.** Both lists put it in
the row's summary line, beside the line count or the terms. The invoice
template has no edit screen at all, so the list is the only place its coding
can be read; the bill template's form is a click away, which is one click too
many to answer "which branch is this rent on".

**The one bug this turned up: a form shared by "new" and "edit".** The
recurring bills page renders one form for both, and its fields are
uncontrolled. Without a key on the form React reuses the same DOM nodes across
a client-side navigation — the text inputs reset because their value attribute
changes, a `<select>` does not. So clicking Edit kept whatever account had been
chosen on the blank form, and saving without touching it silently recoded the
template. The class picker inherited the same defect the moment it was added.
`key={editing?.id ?? "new"}` rebuilds the form and fixes both. Nothing
server-side can see this, so the regression test is an e2e one, and it was
checked against the unfixed page before being kept.

## Receipts: synced files, suggested coding, and why GAMIBOOK does the filing

**The automation was asked for as "a person drops a receipt in a Google Drive
folder and the system picks it up overnight". It is built the other way round:
a person uploads on the Receipts screen and GAMIBOOK files the copy into that
company's Drive folder.** The reason is the OAuth scope. This app holds
`drive.file`, which can see only files it created itself. Reading what somebody
else put in a folder needs `drive.readonly` — a scope Google classes as
restricted, meaning a yearly paid security assessment before it can be used
beyond a handful of test accounts, and read access to the whole of that Drive
rather than one folder. Filing from this side reaches the same destination
through the door already open: one folder per company, a Drive link on every
row, and no new grant.

**The Drive copy is a convenience, never the record.** What is attached to the
recorded expense is the file in this app's own private storage. A receipt
survives somebody tidying the Drive folder, and a book with no Google
connection works exactly as it did before, with no link on the row and a
sentence saying why.

**Reading happens on upload, not at the cut-off.** The 12AM Manila cut-off was
asked for because, with Drive as the intake, something has to decide what is
new. Nothing is waiting on it now: a receipt uploaded at two in the afternoon
is read and reviewable at two in the afternoon. What remains is `receipt-sweep`,
an hourly safety net for the bad day — the reader was briefly down, Drive
answered 503, a lapsed Google connection has since been reconnected, or the API
key was only set this afternoon. Hourly rather than nightly because nothing
depends on it, so trying again sooner is strictly better. It gives up after a
week, because a receipt that has failed for a month will not start working and
retrying it for ever is a bill nobody asked for; the row keeps its reason and a
**File to Drive** button.

**PDFs count as receipts.** Half of what a supplier hands over is a PDF — an
emailed official receipt, a scanned batch — and a queue that took only
photographs sent all of those back to being typed in by hand. The model reads
one natively, so it is a different content block and nothing else. `capture` was
dropped from the file input at the same time: it pushes some phones straight
into the camera, which would make a PDF unchoosable on the device most likely
to be holding one.

**The coding suggestion is the dullest rule that is right most of the time:**
match the vendor name the reader found against the book's own vendor list, then
offer the account and the payment account that vendor's last direct expense
used. No model, no scoring, no learned weights — because the row has to be able
to say *why*, and "Meralco, last coded to 6200 Utilities on 1 September" is a
sentence somebody can agree or disagree with in a second. A confidence
percentage is not. A name that matches only by containing the other says so, so
a wrong match is visible before it is saved.

**It suggests nothing it cannot justify.** A vendor with no direct expense yet
is still filled in — that is the same look-up saved — but the account is left to
be picked. An account retired since it was last used is not offered at all: a
default that cannot be saved is worse than no default. A voided expense is not
history.

**Accepted / Rejected / For review are views of the queue, not a new table.**
The existing `ReceiptUpload` statuses already said exactly this (PENDING and
READY are waiting, APPROVED is recorded, DISMISSED is set aside), so the three
tabs are three filters over one list with counts on each. Rejecting deletes
nothing and Put back is the way out of it.

**One tab, not two.** This was asked for as a separate SYNCED FILES section
alongside the existing photo queue. With uploads coming in through GAMIBOOK
there is nothing to put in a second queue — every receipt is filed to Drive, so
a "Drive" tab beside "Photos" would list the same rows twice. The Photos tab was
renamed **Synced files** and given the three views instead.

**Record is the only step that posts, and it posts what is on the form.** The
reading only decided what the fields were pre-filled with. The Drive link
travels onto the expense as its `receiptUrl` unless somebody typed a different
one, so a reviewer reaches the original from the expense without pasting
anything.

## One Google account, a folder per book

**A company's Drive folder may live in another company's Google account, and
only because an OWNER of both said so.** Somebody keeping five sets of books
does not want five consent screens and five Drives to search; they want one
account holding a separate folder for each book. `Company.driveAccountCompanyId`
names the book whose Google connection is borrowed for filing. Null — the
default, and what every existing company has — means its own.

**It is never inferred.** A fallback to "whichever company in this deployment
happens to be connected" would file one client's receipts into another client's
Drive. The choice is offered only for books the signed-in person owns that are
already connected to Google, and the server re-checks that on save rather than
trusting the select, because a form field is a suggestion and this one hands
another account the filing of a book's paperwork.

**Each book keeps its own folder whoever's Drive it sits in.** The folder id
stays on the company; only the token follows the nomination. Email is untouched
— a company still sends from its own mailbox, which is the one thing that
genuinely cannot be shared, since Gmail will not send as an address the account
does not own.

**The foreign key is ON DELETE SET NULL.** Deleting the company that held the
Google connection must not delete the books filing through it; they fall back to
their own connection and the row says so.

## The receipt review form is the expense form

**There is one expense form, and the receipt queue uses it.** It was briefly a
second form hand-rolled beside the preview, which is how two forms that record
the same thing start disagreeing about what a reference is for. The queue now
renders `ExpenseForm` with everything it already does — the multi-line coding
editor, the Class column, the running total, the keyboard handling — and passes
what is specific to a receipt as props: values to start from, the suggestion
banner, a Record label and the Reject control underneath.

**"Record as" is the one part that had to move into the browser.** A direct
expense has already been paid and says what it was paid from; a bill has not and
says when it falls due. Showing both put a required *Paid from* on a form
recording something nobody has paid — which either posts money out of an account
it never left, or refuses to save for a reason that is not on the screen. The
field that does not apply is **removed**, not disabled, so it is not submitted
at all and the server sees exactly what was asked for. Everything else on the
form stays server-rendered.

**`prefill` is not `editing`.** A read receipt fills the form in, but nothing
has posted: there is no entry to reverse and no "this will be corrected"
warning to show. Conflating the two would have put that warning on every
receipt.

**`compact` lowers the line editor's scroll floor, not its proportions.** The
editor wants 820px before it starts scrolling sideways, and inside the layout's
maximum width, beside a preview, the form column is 736. The columns are
percentages, so at 600px they are still a readable description, a picker, a
class and a dozen characters of money — while the comfortable floor was pushing
the Amount column off the card, which is a comfort that has stopped being one.

**Reject is a filled grey.** `secondary` is a white button with a hairline
border: fine beside a primary button that carries the eye, invisible when it is
the only control in its corner.

## The Drive copy is named after what was recorded

**`YYYY-MM-DD_Vendor Name.jpg`, settled when somebody presses Record or
Reject.** The file is filed at upload, when all that is known is what a model
read off the picture; what it actually *was* is decided later. So the copy is
renamed then, from the date and vendor on the form rather than the reader's
guess, and from the vendor's name **as the books have it** — "MERALCO ELECTRIC
COMPANY" on a till roll is the same party as "Meralco" in the vendor list, and
the folder should agree with the ledger.

**Rejecting settles the name too.** Nothing was recorded, so the best available
date and vendor are the ones that were read; a rejected receipt is still a
decision, and the folder should say so rather than keeping a provisional name.

**Record is also the last chance to reach Drive at all.** A receipt whose
upload-time filing failed, or whose book was connected to Google only
afterwards, is filed on the way through rather than renamed.

**A receipt with nothing to go on keeps its own filename.** `1970-01-01_Unknown`
is a lie, and it sorts to the top of the folder.

**None of this can fail a recording.** The expense is posted and the ledger is
right whatever Google says; a rename that fails leaves the copy under its old
name, which is the thing that matters, and the reason lands on the row.

## Drive is connected on its own, and sees only its own folder

**A separate `DriveConnection`, not the mailbox row.** Filing to Drive used to
ride on whatever Google connection a book had for email. Two things were wrong
with that. The consent screen asked for `gmail.send` and `gmail.modify` as well
— read and label access to a mailbox, to copy a photograph into a folder. And
`connectMailbox` upserts the single `EmailConnection` row and clears the other
provider's credentials as it goes, so a book sending through SMTP would have
lost its mailbox password to the act of switching Drive on. Connecting Drive now
writes its own row and touches nothing else.

**The grant is `drive.file`, and that is the whole answer to "can it see my
other files".** An app holding `drive.file` can see only the files it created
itself — not as a policy GAMIBOOK follows, but because Google refuses every
other request. The folder GAMIBOOK makes for a book is therefore the entire
extent of what GAMIBOOK can reach in that Drive, whatever else is in there, and
one folder per book is the natural consequence rather than a setting to get
right. `drive.readonly`, which can see everything, is a *restricted* scope and
would need a paid annual security assessment; it is not worth wanting.

**`include_granted_scopes` is deliberately absent** from the consent URL. With
it, Google folds in whatever that account granted some other time, and a book
could end up holding mail permissions nobody asked for on this screen. What the
screen asks for is all there is.

**Books already connected for bills by email keep working.** `driveAccessToken`
prefers the Drive-only row and falls back to a mailbox grant that happens to
carry `drive.file`, so nothing has to be reconnected. A book with neither is
told to connect Drive — not, as the old error read, that it has no Google
mailbox.

**Disconnecting forgets the grant and leaves the files.** They are the person's
own files in their own Drive. The folder id is kept, so reconnecting the same
account picks the same folder up instead of making a second one.

## P&L by day

**One report, two grains.** By day and by month differ in nothing but how wide
a column is, so they are one engine, one table component and one pair of
exports, parameterised by grain. Two copies would have started identical and
then drifted — a drill-down fixed on one, a subtotal ordered differently on the
other — and the statement order is not a detail worth re-typing: a gross profit
printed after the expenses is not gross profit. `seriesTree` and `columnsTree`
were the same function under two names for the same reason, and are now one.

**It opens on the last seven days.** Every other report opens on the financial
year, which by day is three hundred and sixty-five columns: a wait, then a
sideways scroll, then the realisation that you wanted this week. A week is what
somebody looking at daily figures came for. The period picker reads "Custom
dates" and shows them, because a control saying one thing while the dates below
it say another is worse than no control.

**Every day in the range gets a column, posted to or not.** The table is a
calendar. Dropping the empty days would narrow it considerably — most days in a
month have nothing on most accounts — at the cost of making a gap invisible,
and columns that are not consecutive dates cannot be read across. A quiet week
should look quiet.

**The column says its weekday**: "Tue, Dec 22", not "Dec 22". A studio whose
Saturday outsells its Tuesday can only see that if the weekday is on the
column; counting back from a date is not reading a report. The year is added
only when the range crosses one, where "Dec 31" and "Jan 1" would otherwise be
ambiguous.

**Past 400 days it refuses and says so.** The column builder has always stopped
at 400 — unreachable by month, four hundred of those being thirty years, but a
two-year range by day meets it. A table whose columns stop partway has a total
that disagrees with them, which is the one thing a report may not do. So the
page checks the length first and offers P&L by month, which covers any period.

## A parent account is kept when its sub-accounts are shown

**The subtotal was disappearing from exactly the charts that need it.** Reports
drop accounts with nothing in the period, which is right — a chart of three
hundred accounts should not print three hundred lines to show the dozen that
moved. But a parent used as a heading has nothing posted *to it*: everything
sits on the leaves. So the parent fell to that filter, `treeOrder` then had
nowhere to file its children, they flattened to the top level, and the roll-up
that was the entire point of grouping them was never printed. A chart imported
from other software, where parents are almost always headings, lost every
subtotal it had.

**So a parent is kept whenever a child of it survived the filter.** Its own
line reads nil, which is true and is what a parent with no postings of its own
is worth; the roll-up under its children is the figure somebody was looking
for. A parent whose children were all quiet too stays out, as before.

**No total moves.** The parent contributes nil to the section, and the roll-up
is a printed line rather than a figure anything sums — `Total income` is what
it always was. The fix is in one helper that all four P&L views share (plain,
by month, by day, by class), because a subtotal appearing on one report and not
another is how two reports come to disagree.

## A vendor can be added without leaving the expense

**The pop-out does not navigate, and that is the whole feature.** The moment
this exists for is a receipt in hand from somebody not on the list yet, with
the date, reference and coding already typed. Sending that person to the
Vendors screen loses all of it, so in practice they code the expense to the
wrong vendor instead. So the action returns the new vendor rather than
redirecting or revalidating, and the only things that change on the page are
the list and what is selected in it.

**Two fields, not the whole vendor form.** A name and the currency they bill
in is what an expense needs; terms, address and the email settings have
defaults and a page of their own. "More fields" links to that page for anyone
who wants it now.

**A name already on the list selects it rather than making a second.** Matched
without regard to case, because two vendors spelled the same way are a
reconciliation problem later and nobody means to make one. The pop-out says
which of the two happened.

**The dialog's fields carry no `name` attribute.** A modal `<dialog>` is
painted in the top layer but still sits inside the expense form in the DOM, so
a named input there would be posted with the expense. The two values are read
off refs.

**It checks the section itself.** A Server Action is a public endpoint whatever
the page around it renders, and a consultant is not a vendor for permissions —
`CONSULTANTS` and `VENDORS` are different sections, so which one is checked
follows the kind being added rather than the caller's word for it.

**`m-auto` on both dialogs.** Tailwind's preflight sets `dialog { margin: 0 }`,
which overrides the centring a modal dialog does for itself and drops it in the
top-left corner. "Add task" had been rendering that way too.

## "+ New" lives in the picker, and a vendor is required

The quick-add pop-out started life as a button beside the vendor dropdown.
It is a row inside the dropdown now — the first one, above the names — because
that is where somebody is already looking when they discover the name they
want is not there. A button beside the field is a second place to look, and it
competes with the field for the same glance.

The row is not a value. Choosing it opens the pop-out and puts the selection
straight back where it was, so `vendorId` only ever carries a real id or
nothing, and cancelling leaves the field on what it held before.

That left "None" and "+ New vendor…" sitting next to each other as the two
rows nobody wants, so the vendor is required now — on direct expenses as well
as bills, and on the receipt review screen. An expense with no vendor cannot
be looked up by vendor afterwards, and "who was that?" is the question a
year-old receipt gets asked. Enforced in the form actions rather than in
`recordExpense`, so the spreadsheet importer and anything else that posts
without a form keeps working: existing expenses with no vendor stay as they
are, but editing one now asks for a vendor before it saves.

Customers get the same picker on invoices, sales receipts, sales orders and
recurring templates. `quickAddParty` grew a third kind rather than a second
action: the section it checks follows the kind, so a customer is added under
SALES and a vendor under VENDORS, and a Server Action that is a public
endpoint cannot be talked into the wrong one by its caller. The sales screens
show the currency beside the name, so a quick-added customer reads the same
way as the rest of the list.

## Dates and a vendor on the expenses list

The expenses list is the screen somebody opens to answer a question — what
did we pay this vendor in November? — and the answer used to be scrolling.
It takes the period dropdown every other screen uses, so "Last month" means
the same dates here as on a report, plus a vendor dropdown listing every
vendor the section may see rather than only the ones on the page: the point
of a filter is to find what is not already in front of you.

Three things follow the filters rather than ignoring them: the Direct
expenses and Bills tabs keep them when you switch, the Export to Excel link
carries them, and the empty state says it is the filter that is empty, not
the book. An export that quietly held a year while the screen held a month
would be believed, so the screen and the route share one `expenseFilters`.

The query changed shape while doing it. The page used to take the hundred
most recent rows of both kinds and then split them in memory, so a busy month
of bills could push direct expenses off a list that said nothing about it.
It now asks for one kind, one page at a time, with a count beside it.

## The header wears the book's colour

The accent already moved with the company — the wordmark, the buttons, the
links — but the band across the top stayed a fixed slate, and that band is the
largest piece of colour on the screen. The original note said structural greys
should not shift character between companies; that trade is the wrong way
round here. "Which book am I in?" is asked far more often than it is answered
by reading the switcher, and a wrong answer puts a receipt in the wrong set of
books. So the band is `bg-brand-100` and nothing else changed: the variables
behind `brand` are already rescoped per company, so one class is every colour.

Two accents were added, indigo and slate, because six accents and seven books
means two books that look alike — which is the whole failure this is meant to
prevent. Slate is the structural grey promoted to an accent, for the book that
wants no colour at all and still needs a band of its own; in dark mode its 950
is the page background itself, so it is lightened one step or the band would
disappear.

Books created before the accent existed all sat on the default, so a migration
spreads them: oldest keeps what it has, and only a book wearing a colour an
older one in the same organization already wears is moved. A colour somebody
chose on purpose survives unless it is a duplicate, and running it twice
changes nothing the second time.

## A customer filter on the sales receipts list

The dates were already there; the name is the other half of how the question
gets asked — a studio takes a dozen receipts a day, and "what did this member
pay" is not a scrolling problem. Same shape as the expenses list: every
customer in the book in the dropdown rather than only the ones on the page,
Clear beside Apply, and an empty state that says it is the filter that is
empty rather than the book.

Keying the filter fields is not decoration. They are uncontrolled inputs, and
the client router keeps a component mounted across a navigation it considers
the same screen, so Clear emptied the filter and left the old customer's name
sitting in the box — a list that disagrees with the control above it. A `key`
that follows what the field is showing remounts it when the answer changes.
The same fix went on the expenses list, which had the bug too.

## The invoices list joins the others

It had status buttons and nothing else, which answers "what is unpaid" and no
other question. The period dropdown and the customer picker join them rather
than replacing them, and the three have to survive each other: a status button
carries the dates and the name in its link, and the form posts the status back
hidden, so applying dates does not quietly drop the status somebody chose.

Clear drops the dates and the customer but keeps the status, because the
status is a tab in the way the others are not — it is where you were, not what
you asked for.

All three sales and purchase lists now read the same way: whole-book dropdown,
Apply, Clear, and an empty state that names what was asked for rather than
claiming the book is empty.

## The last three lists, and a sequence nobody had

Purchase orders had status and vendor and wanted dates; sales orders had
nothing; credit notes had nothing but their two tabs. All three now carry the
period dropdown, and sales orders and credit notes carry their party picker
too. Two things are deliberate: a credit note's tab rides along hidden,
because the two tabs are two *sections* and a filter must never move somebody
between them; and purchase orders' "Reset" is now "Clear", because five
screens doing one thing should use one word for it.

Writing the tests turned up the bug behind a failure that had been written off
as pre-existing for weeks. Purchase orders shipped with `PURCHASE_ORDER` added
to the sequences a *new* company is given, and nothing was done for the
companies that already existed — so issuing a purchase order on any older book
threw "No PURCHASE_ORDER sequence configured" and left it a draft. Sales
orders had had the same gap, patched at the time by a loose SQL file somebody
had to remember to run. Both are a migration now, idempotent, and the dev seed
grew the row it was missing.

The second failure was the test's own: it waited for `/expenses/[a-z0-9]+`,
which `/expenses/new` satisfies, so it carried the empty form around as the
bill it had just recorded.

## One box for a column of boxes, and one more list narrowed

The send screens list everything waiting to go out and the usual answer is
"all of them", which was fifty clicks and fifty chances to miss one. The
header box ticks the lot. It carries no `name`, so nothing extra is posted; it
drives only the boxes that are there, which is why a consultant marked not to
be emailed — who has no box — cannot be swept up by it; and it goes
indeterminate when somebody unticks a row, rather than claiming "all" over a
list that is not all.

Consultant bills got the period and the consultant, the same shape as the
other lists. The kind stays on the query whatever the filter says: that list
is the Consultants section, and no filter may widen it to a regular vendor.

A note on the test suite, since it cost an afternoon. Six specs were failing
and had been written off as pre-existing. Five were nothing of the sort: the
dev database had years of e2e residue in it — cash at minus four million —
and they passed on a reseed. The sixth was ours: `getByText` on the expenses
page now also matches the `<option>` in the new vendor filter, so the
assertion was scoped to the table. The dev seed also handed its second
company the same accent as its first, which the per-book header colour made
visible; it has its own now.

## A bulk send that finishes itself

A send runs in 45-second passes so the server cannot cut it off with a message
half-uploaded. That was right and stays. What was wrong is what happened
between passes: the queue sat behind a Continue sending button, so eighteen
work orders meant standing over the screen pressing it. The page now asks for
the next pass as soon as the last one lands.

It runs while the page is open and nowhere else. Closing the tab leaves the
batch exactly where it stopped, resumable as it always was — emails do not go
out with nobody watching, which was the explicit instruction about sends.

Two flags steer it and both live in the address rather than in the browser,
because the page navigates to itself after every pass and anything held in the
component would have to survive that: `paused=1` is the person pressing Stop,
and `was=<queue length>` is what the pass that just finished started from. A
queue no shorter than `was` means that pass sent none of them, so it stops and
shows the results instead of asking for the same pass forever. `was` is read
as digits or not at all — an empty string is zero to `Number()`, and zero
would read as "no progress" and wedge every send behind it.

The client component holds one piece of state: the count it has already asked
a pass for. Not whether it has mounted — a navigation to the same page can
leave it mounted — because two passes against one queue race for the same
items, and the loser's work is somebody's second copy.

Verified by forcing the pass budget to 1 ms, which sends one message per pass:
a three-message batch went from selection to "All 3 emails went out" through
three chained passes with nothing clicked after Send selected.

## Deposits and cheques under Banking

Two ways money moves that the app had no screen for, now both on Banking and
on Quick actions.

**Record deposit** posts a general entry shaped like the statement line it
will be reconciled against: one debit to the account the money went into, and
a credit per source. A day's takings banked with a refund cheque is two lines
and one deposit, because that is what the bank will show. It refuses a line
coded to the account being deposited into — a pair of entries that cancel is
not a deposit — and it says so rather than posting them.

It is deliberately not a document. A sale belongs on a sales receipt or an
invoice, where the customer and the item are recorded; coding takings straight
to income from here would lose that. What it is for is money no document
covers — interest, a bank refund, capital put in — and for emptying
undeposited funds into the bank, where the receipts behind the balance are
already recorded. Linking a deposit to the individual receipts sitting in
undeposited funds was considered and declined for now: it needs a record of
its own so nothing can be deposited twice, and the simple form was the ask.

**Record check** is a direct expense and not a new kind of record. A cheque is
money out of an account, coded to what it bought, against whoever was paid —
exactly an expense — so it lands in the expenses list, on the P&L and in the
vendor's history with everything else. A separate cheque register would have
meant two places to look for the same spending. The screen changes only what a
cheque needs: it can be drawn on a bank account and not a credit card, and the
reference is called the cheque number, which is what is printed on the stub
and what the statement will show when it clears.

The reference field learned a label rather than being duplicated, and the
create action learned where to send a refusal back to. Both are one-line
changes that avoided a second copy of the expense form.

## Pickers you can type into

A dropdown only ever jumped to the first letter, which is no use against a
chart of a hundred accounts or a list of several hundred vendors: finding
"2100 Loan Payable" meant knowing it was filed under Liabilities and scrolling
past everything between. Typing now narrows the list to the rows that contain
what was typed — every word, anywhere, in the code or the name — so "loan"
finds "2100 Loan Payable" and "1210 Staff Loans", and "2100" finds it by
number.

It is still a `<select>` underneath, and that is the point. The select holds
the value, so every form posts exactly what it always did, each server action
reads one field, and a browser with no script — or one where the component
fails to hydrate — gets the dropdown it had before rather than a dead text
box. The search box only appears once the page is live in a browser. Three
details follow from that arrangement and are worth writing down:

- `required` moves to the box somebody can see. The select is hidden once the
  box exists, and a browser refuses to report a validation failure on a field
  nobody can see.
- Nothing chosen leaves the box empty, with "Select…" or "None" as its
  placeholder rather than its value. Words sitting in the box look like an
  answer, and `required` would have counted them as one.
- The list is drawn against the window rather than inside the field. A picker
  on a document line sits in a table that scrolls sideways, and anything drawn
  inside that table is cut off at its edge.

What it will not do is accept something that is not on the list. Typing is for
finding, not for adding: an account that does not exist cannot be posted to,
and a half-typed vendor name is how one supplier ends up in the books twice.
Screens that can add on the spot keep "+ New …" as a row in the list — an
action, never a value — and it stays at the top while the names below it
narrow.

Two forms of the same component, because the screens are in two shapes.
Pickers built from data (accounts grouped by where they sit in the chart,
parties, classes, items) pass groups; the long tail of screens that already
wrote their own `<option>`s pass those instead and are read as they stand.
The group headings survive into the list, so a purchase coded to an asset
still looks different from an expense while it is being chosen.

While the list is open, the arrow keys, Enter and Escape belong to it and stop
there. The line grid reads Enter as "move down", and without that the account
chosen with Enter came with a new blank row underneath it.

## Copying a document

**Copy** sits beside Edit on a bill, a direct expense, a consultant bill, an
invoice and a sales receipt. It opens a new document filled in from that one
and stops: nothing is posted, nothing is issued, and the two are unrelated in
the ledger. A copy is a document in its own right, with its own number when it
comes to be issued — the same bargain the journal entry's "Copy to a new
entry" has always made.

Three things deliberately do not come with it:

- **The date.** A copy opens dated today. The reason to copy last month's bill
  is that it is this month's turn, and a date silently inherited from three
  months ago is the kind of mistake only found when the period will not close.
  A bill's due date goes with it, since that is worked out from the date and
  the terms.
- **The receipt or file link.** One scan belongs to one document. The same
  image filed against two expenses is how a supplier gets paid twice.
- **A number this business issues.** A sales receipt's number is left blank,
  because two receipts cannot share one. A purchase's reference *is* carried
  over, because it is the supplier's number, usually a step on from the last
  one — retyping the whole string to change one character of it is the work
  this is meant to save.

The copy says where it came from in a note above the form, and asks for the
date and the reference to be checked. Copying is also offered on a voided
document, which is exactly when redoing something is wanted.

## Unpaid bills and open invoices

Two list reports beside the aging ones: **Unpaid bills** under Vendors, and
**Open invoices** under Customers. The aging reports answer how old a debt is;
these answer which documents make it up — grouped by the party, counted,
oldest first, with a subtotal per party and the full amount shown beside what
is left on each document.

Both read the same `openPayablesAsOf` / `openInvoicesAsOf` queries the aging
reports read, so the two can never disagree about what was outstanding on a
date. That is also why both take an "as of" date rather than a period: a
document is open or it is not, and the question is always asked about a
moment. A draft is not on either report, because nobody owes anything on a
document that has not been issued.

Past due is left blank rather than negative on a document that is not yet due.
A line shows its own currency, and the subtotals are in the book's currency at
each document's own rate, with a note under the table whenever the two differ.

Unpaid bills includes vendor credits, which show negative — the same way the
A/P aging counts them, since a credit lowers what that payee is owed whether or
not it has been set against a particular bill. There is no PDF of either report
yet: the PDF renderer is wired to the scheduled-report kinds, so adding one
means adding a kind to that enum, and the file export covers the need for now.

## Reports export as Excel, not CSV

Every report's export button is now **Export to Excel** and produces a real
`.xlsx`. A CSV threw away the thing that made the report readable — the
heading block, the indentation that shows which account sits under which, the
rule above a total — and people were rebuilding the report by hand in Excel
after opening it. The workbook keeps the shape that was on the screen:

- The company, the report's name, the date or period and the currency sit
  above the table, as on the page.
- Figures go in as numbers with an accounting format, so a column can be
  summed and a negative reads as `(1,234.00)`. A CSV of `"1,234.00"` arrives
  as text that looks right and totals to zero.
- Sub-accounts are indented under their parent, group headings are bold, and
  a total is ruled above (a grand total is double-ruled below).
- The column headings are frozen, and wide reports print landscape, scaled to
  one page across.

One sheet per file, no formulas and no colour beyond a grey header row: the
file is something to read, print and paste from, not an application. The
library is `src/lib/reports/xlsx.ts`; each report describes its sheet and the
builder does the rest, so the eleven exports cannot drift apart.

The CSV routes are gone rather than kept alongside. Two exports of one report
means two things to keep in step with the screen, and the second one is always
the one that is wrong. The company data export (Settings) is still CSV, which
is right: that one is a data dump for another system to read, not a report for
a person.

## A drilled line opens its own document

The drill-down behind a report figure, and the account ledger beside it, now
carry a **Reference** column: the document's own number — a supplier's
reference, an invoice number, a work order number — linked to that document's
page. Clicking the reference on a direct expense opens that expense, not a
list of expenses.

Two things changed to make that work. The source link used to point at the
register (`/expenses`, `/bill-payments`), which left the reader to find the
row again; it now points at the document itself. And the references are read
in one query per kind for the whole page, rather than one per line: a capped
drill-down is a thousand lines, and a thousand round trips is a page that
never loads.

A line with no document of its own — a manual entry, a reclassification, an
opening balance — shows a dash. The entry number beside it already opens the
journal entry, which for those *is* the document. A bank transaction shows its
reference, which is what the statement calls it, but has no page to link to.

Every lookup is scoped to the company, so a line carrying an id from another
book (a crafted URL, a bad migration) prints nothing rather than somebody
else's reference. The account detail export carries the column too.
