import type { AccountSubtype, AccountType } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { CompanyScope } from "@/lib/company-scope";
import { writeAudit } from "@/lib/audit";
import { SUBTYPES_BY_TYPE } from "./accounts";
import { checkParent, PARENT_PROBLEM_MESSAGES, type ParentProblem } from "./account-tree";

/**
 * Editing an account you added yourself (SPEC §4.1).
 *
 * Three fields are labels and change freely: the code, the name and the
 * description. Renaming "Teachers- Hoops" or renumbering it from 6400 to 5200
 * moves nothing in the ledger — every posting refers to the account by id, so
 * the figures are identical before and after. Only the sort order of the
 * reports changes, which is the point of renumbering.
 *
 * Two fields are not labels:
 *
 *   **Subtype** decides which section of the P&L or balance sheet the account
 *   lands in. Moving one from Expense to Cost of Sales is a legitimate and
 *   common correction — it is how gross margin gets fixed — but it restates
 *   every period the account has postings in. Allowed, and said out loud.
 *
 *   **Type** is the accounting equation itself. An account that has been
 *   posted to cannot change it: an expense reclassified as an asset silently
 *   rewrites every past P&L and balance sheet, and no amount of warning text
 *   makes that a thing to offer casually. Before anything is posted it is just
 *   a mistake to fix, so it is allowed then.
 *
 * One field is neither: **parent**. Naming a parent files this account under
 * it in every report, and takes the parent's type and subtype with it, because
 * a subtotal has to sit inside one section (see `account-tree.ts`). That makes
 * choosing a parent a way of moving an account's section, so it restates
 * reports exactly as a subtype change does, and is said out loud the same way.
 *
 * The same rule read from the other end: moving a parent moves its
 * sub-accounts. If `6000 Payroll` is re-filed from Expense to Cost of Sales,
 * `6010 Teachers` goes with it, or the subtotal would be split across two
 * sections of the P&L and neither section would add up. So the children are
 * updated in the same transaction, and a type change is refused when the
 * children have postings even if the parent itself has none.
 *
 * System accounts are not editable at all. The app posts to them by key, and
 * their names and codes are what every other screen and report says.
 */

export type AccountEditProblem =
  | "notFound"
  | "system"
  | "code"
  | "name"
  | "duplicate"
  | "subtype"
  | "typeLocked"
  | "typeLockedChildren"
  | ParentProblem;

export const ACCOUNT_EDIT_MESSAGES: Record<AccountEditProblem, string> = {
  notFound: "That account is no longer here.",
  system: "System accounts cannot be edited — the app posts to them by name.",
  code: "A code is required.",
  name: "A name is required.",
  duplicate: "Another account already uses that code.",
  subtype: "Pick a subtype that belongs to the account's type.",
  typeLocked:
    "This account already has postings, so its type cannot change — that would rewrite every report it appears in. Deactivate it and add a new one instead.",
  typeLockedChildren:
    "A sub-account of this one already has postings, and sub-accounts move with their parent, so the type cannot change — that would rewrite every report they appear in.",
  ...PARENT_PROBLEM_MESSAGES,
};

export type AccountEditInput = {
  code: string;
  name: string;
  description?: string | null;
  type: AccountType;
  subtype: AccountSubtype;
  /** The account to file this one under, or null for a top-level account. */
  parentId?: string | null;
};

export type AccountEditResult =
  | { ok: true; code: string; name: string; restatesReports: boolean }
  | { ok: false; problem: AccountEditProblem };

/** What the edit screen may offer, given what has already been posted. */
export async function editableFields(
  scope: CompanyScope,
  accountId: string,
): Promise<{ editable: boolean; typeLocked: boolean; postings: number } | null> {
  const account = await prisma.account.findFirst({
    where: { id: accountId, ...scope.where },
    select: { id: true, isSystem: true, _count: { select: { lines: true } } },
  });
  if (!account) return null;
  return {
    editable: !account.isSystem,
    typeLocked: account._count.lines > 0,
    postings: account._count.lines,
  };
}

export async function updateAccount(
  scope: CompanyScope,
  accountId: string,
  input: AccountEditInput,
): Promise<AccountEditResult> {
  // companyId in the filter is what stops an id from another company working,
  // whatever the caller sends.
  const account = await prisma.account.findFirst({
    where: { id: accountId, ...scope.where },
    include: {
      _count: { select: { lines: true } },
      // Sub-accounts follow this one's type and subtype, so what they hold is
      // part of deciding whether those two may change at all.
      children: { select: { id: true, _count: { select: { lines: true } } } },
    },
  });
  if (!account) return { ok: false, problem: "notFound" };
  if (account.isSystem) return { ok: false, problem: "system" };
  const childPostings = account.children.reduce((total, child) => total + child._count.lines, 0);

  const code = input.code.trim();
  const name = input.name.trim();
  if (!code) return { ok: false, problem: "code" };
  if (!name) return { ok: false, problem: "name" };

  // Settled before the type is judged, because a parent decides it: a
  // sub-account is filed with its parent, so the type and subtype on the form
  // give way to the parent's rather than contradicting them.
  const parentId = input.parentId?.trim() || null;
  const check = await checkParent({
    companyId: scope.companyId,
    accountId: account.id,
    parentId,
  });
  if (!check.ok) return { ok: false, problem: check.problem };
  const type = check.parent ? check.parent.type : input.type;
  const subtype = check.parent ? check.parent.subtype : input.subtype;

  const typeChanged = type !== account.type;
  if (typeChanged && account._count.lines > 0) {
    return { ok: false, problem: "typeLocked" };
  }
  if (typeChanged && childPostings > 0) {
    return { ok: false, problem: "typeLockedChildren" };
  }
  if (!SUBTYPES_BY_TYPE[type]?.includes(subtype)) {
    return { ok: false, problem: "subtype" };
  }

  if (code !== account.code) {
    const clash = await prisma.account.findFirst({
      where: { ...scope.where, code, id: { not: account.id } },
      select: { id: true },
    });
    if (clash) return { ok: false, problem: "duplicate" };
  }

  const description = input.description?.trim() || null;
  // A subtype move re-files the account in the reports, so every period it has
  // postings in reads differently afterwards. Worth telling the person who
  // just did it rather than leaving them to notice.
  const sectionMoved = subtype !== account.subtype || typeChanged;
  const restatesReports =
    (sectionMoved || parentId !== account.parentId) &&
    account._count.lines + (sectionMoved ? childPostings : 0) > 0;

  // One transaction, because a parent in one section with its children in
  // another is a report that does not add up, however briefly.
  await prisma.$transaction(async (tx) => {
    await tx.account.update({
      where: { id: account.id },
      data: { code, name, description, type, subtype, parentId },
    });
    if (sectionMoved && account.children.length > 0) {
      await tx.account.updateMany({
        where: { id: { in: account.children.map((child) => child.id) } },
        data: { type, subtype },
      });
    }
  });

  await writeAudit({
    companyId: scope.companyId,
    userId: scope.userId,
    action: "account.updated",
    entityType: "Account",
    entityId: account.id,
    summary: `${account.code} ${account.name} → ${code} ${name}`,
    data: {
      from: {
        code: account.code,
        name: account.name,
        type: account.type,
        subtype: account.subtype,
        description: account.description,
        parentId: account.parentId,
      },
      to: { code, name, type, subtype, description, parentId },
      postings: account._count.lines,
      subAccountsMoved: sectionMoved ? account.children.length : 0,
    },
  });

  return { ok: true, code, name, restatesReports };
}
