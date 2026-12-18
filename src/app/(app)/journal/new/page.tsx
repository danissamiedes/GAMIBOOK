import { pageTitle } from "@/lib/brand";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { postJournalEntry } from "@/lib/ledger/post";
import { parseMoney } from "@/lib/money";
import { isoDate, parseAccountingDate, today } from "@/lib/dates";
import { PostingError } from "@/lib/errors";
import {
  JournalLineEditor,
  type JournalEditorLine,
} from "@/components/journal-line-editor";
import { SYSTEM_ACCOUNTS } from "@/lib/ledger/accounts";
import { withParentNames } from "@/lib/ledger/account-tree";
import { Alert, Button, Card, Field, Input, PageHeader } from "@/components/ui";
import Link from "next/link";
import { activeClasses, classIdsFromForm } from "@/lib/classes/classes";

export const metadata = { title: pageTitle("New journal entry") };

/**
 * A new entry, optionally opened from an existing one (`?copy=<id>`).
 *
 * Copying is a drafting convenience and nothing else: it fills the form in
 * and stops. Nothing is posted, nothing links the two entries in the ledger,
 * and every field is yours to change first — which is the point, since the
 * reason to copy a monthly accrual is usually that one number has moved.
 *
 * The copy opens dated today rather than on the original's date. A repeated
 * entry almost always belongs in the period you are in now, and a date
 * silently inherited from three months ago is the kind of mistake that is
 * only found when the period will not close.
 */
export default async function NewJournalEntryPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; copy?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  const { error, copy } = await searchParams;

  const accounts = await prisma.account.findMany({
    where: { ...scope.where, isActive: true },
    orderBy: { code: "asc" },
    select: { parentId: true, id: true, code: true, name: true },
  }).then((rows) => withParentNames(scope.companyId, rows));

  const classes = await activeClasses(scope.companyId);

  const source = copy
    ? await prisma.journalEntry.findFirst({
        where: { id: copy, ...scope.where },
        select: {
          id: true,
          entryNumber: true,
          memo: true,
          lines: {
            orderBy: { lineNumber: "asc" },
            select: {
              debit: true,
              credit: true,
              description: true,
              classId: true,
              account: {
                select: { id: true, code: true, name: true, isActive: true, systemKey: true },
              },
            },
          },
        },
      })
    : null;

  /**
   * Two kinds of line cannot come across as they are, and both are better
   * said here than discovered when the server refuses the entry.
   *
   * An inactive account is no longer on the list to choose from. And a
   * control account — A/R, A/P — has to name the customer or vendor it is
   * for, because aging is read from the ledger rather than from the document
   * tables (SPEC §4.2); this form has no column for that, so those lines
   * belong on a document, not here. Either way the amount and the wording
   * are kept and only the account is cleared, so there is something to work
   * from rather than a blank row.
   */
  const needsParty = new Set<string>([
    SYSTEM_ACCOUNTS.ACCOUNTS_RECEIVABLE,
    SYSTEM_ACCOUNTS.ACCOUNTS_PAYABLE,
  ]);
  const recode: string[] = [];
  const initialLines: JournalEditorLine[] | undefined = source?.lines.map((line, index) => {
    const account = line.account;
    const party = account.systemKey ? needsParty.has(account.systemKey) : false;
    const usable = account.isActive && !party;
    if (!usable) {
      recode.push(
        `Line ${index + 1} was ${account.code} ${account.name}${
          party ? " — a control account, which only a document can post to" : " — now inactive"
        }`,
      );
    }
    return {
      accountId: usable ? account.id : "",
      description: line.description ?? "",
      debit: line.debit.isZero() ? "" : line.debit.toFixed(2),
      credit: line.credit.isZero() ? "" : line.credit.toFixed(2),
      // A copy keeps the original's class: the whole point of copying a
      // monthly accrual is that it is the same entry with a new date.
      classId: line.classId ?? "",
    };
  });

  async function post(formData: FormData) {
    "use server";
    const inner = await sectionScope("REPORTS");

    const date = parseAccountingDate(String(formData.get("date") || ""));
    if (!date) redirect("/journal/new?error=date");

    const memo = String(formData.get("memo") || "").trim() || null;
    const lineCount = Number(formData.get("lineCount") || 0);
    // Which entry this was drafted from, for the audit trail alone. The
    // ledger does not record it: a copy is an entry in its own right, and
    // saying otherwise in the books would imply a relationship — a
    // correction, a reversal — that a copy does not have.
    const copiedFrom = String(formData.get("copiedFrom") || "").trim() || null;

    const classIds = await classIdsFromForm(inner.companyId, formData, lineCount);

    const lines = [];
    for (let index = 0; index < lineCount; index++) {
      const accountId = String(formData.get(`line-${index}-accountId`) || "");
      if (!accountId) continue;

      const debit = parseMoney(String(formData.get(`line-${index}-debit`) || ""));
      const credit = parseMoney(String(formData.get(`line-${index}-credit`) || ""));
      if (!debit && !credit) continue;

      lines.push({
        accountId,
        debit: debit ?? 0,
        credit: credit ?? 0,
        description: String(formData.get(`line-${index}-description`) || "").trim() || null,
        classId: classIds[index],
      });
    }

    try {
      const entry = await postJournalEntry({
        companyId: inner.companyId,
        date,
        memo,
        sourceType: "MANUAL",
        userId: inner.userId,
        role: inner.role,
        lines,
      });
      await writeAudit({
        companyId: inner.companyId,
        userId: inner.userId,
        action: "journal_entry.posted",
        entityType: "JournalEntry",
        entityId: entry.id,
        summary: `Entry ${entry.entryNumber}${memo ? ` — ${memo}` : ""}${
          copiedFrom ? " (drafted from a copy)" : ""
        }`,
        data: copiedFrom ? { copiedFromEntryId: copiedFrom } : undefined,
      });
      redirect(`/journal/${entry.id}`);
    } catch (thrown) {
      if (thrown instanceof PostingError) {
        redirect(`/journal/new?error=${encodeURIComponent(thrown.message)}`);
      }
      throw thrown;
    }
  }

  return (
    <>
      <PageHeader
        title={source ? `New journal entry — copied from ${source.entryNumber}` : "New journal entry"}
        description="Debits must equal credits. Once posted, an entry can only be corrected by reversing it."
      />
      {error ? (
        <Alert tone="error">{error === "date" ? "Enter a valid date." : error}</Alert>
      ) : null}
      {copy && !source ? (
        <Alert tone="warning">
          That entry could not be found in this company, so there was nothing to copy. The form
          below is a blank one.
        </Alert>
      ) : null}
      {source ? (
        <Alert tone="info">
          Filled in from entry{" "}
          <Link className="underline" href={`/journal/${source.id}`}>
            {source.entryNumber}
          </Link>
          , dated today. Change whatever you need — nothing is posted until you press Post entry,
          and the original is untouched either way.
        </Alert>
      ) : null}
      {recode.length > 0 ? (
        <Alert tone="warning">
          <strong className="block">
            {recode.length} line{recode.length === 1 ? "" : "s"} came across without an account:
          </strong>
          <ul className="ml-4 mt-1 list-disc">
            {recode.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <span className="mt-1 block">
            Choose an account for each, or remove the line. The amounts are as they were.
          </span>
        </Alert>
      ) : null}
      <Card className="mt-4">
        <form action={post} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Date" hint="The accounting date. No time zone applies.">
              <Input type="date" name="date" defaultValue={isoDate(today())} required />
            </Field>
            <Field label="Memo">
              <Input
                name="memo"
                placeholder="What this entry is for"
                defaultValue={source?.memo ?? ""}
              />
            </Field>
          </div>
          {source ? <input type="hidden" name="copiedFrom" value={source.id} /> : null}
          {/* Keyed by what it was opened from: the editor seeds its state once,
              on mount, and without this a client-side move from a blank form
              to a copied one would keep the blank rows. */}
          <JournalLineEditor
            key={source?.id ?? "blank"}
            accounts={accounts}
            classes={classes}
            initialLines={initialLines}
          />
          <Button type="submit">Post entry</Button>
        </form>
      </Card>
    </>
  );
}
