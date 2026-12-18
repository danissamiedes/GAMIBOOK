import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PostingError } from "@/lib/errors";

/**
 * Classes: the second dimension on a line (SPEC §12.1 extension).
 *
 * The one rule the whole feature rests on: **a book with no classes shows no
 * class anywhere.** Every form asks for this company's classes and renders the
 * column only when the list comes back non-empty, so a book that has never
 * opened one is exactly the book it was before the column existed. That is why
 * `activeClasses` returns a plain array and not an object with a flag — the
 * emptiness *is* the flag.
 */

export type ClassOption = {
  id: string;
  name: string;
  code: string | null;
};

/** How a class reads in a picker: "CEB — Cebu branch", or just the name. */
export function classLabel(item: { name: string; code?: string | null }): string {
  return item.code ? `${item.code} — ${item.name}` : item.name;
}

/** The classes a form may offer. Inactive ones are history, not choices. */
export async function activeClasses(companyId: string): Promise<ClassOption[]> {
  return prisma.class.findMany({
    where: { companyId, isActive: true },
    orderBy: [{ code: "asc" }, { name: "asc" }],
    select: { id: true, name: true, code: true },
  });
}

/**
 * The classes a form may offer, plus any the document already carries.
 *
 * Correcting a document coded to a class that has since been retired must not
 * silently drop it: the picker shows the retired class as long as this
 * document is on it, and loses it the moment somebody chooses something else.
 */
export async function classesForDocument(
  companyId: string,
  carried: (string | null | undefined)[],
): Promise<ClassOption[]> {
  const ids = [...new Set(carried.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return activeClasses(companyId);

  const all = await prisma.class.findMany({
    where: { companyId, OR: [{ isActive: true }, { id: { in: ids } }] },
    orderBy: [{ code: "asc" }, { name: "asc" }],
    select: { id: true, name: true, code: true },
  });
  return all;
}

/**
 * A class id a form submitted, checked against this company.
 *
 * Returns null for "no class", which is the normal answer. Throws for an id
 * that is not this company's, because that is either a stale form or someone
 * trying their luck, and silently dropping it would put the line in
 * Unclassified without saying so.
 */
export async function readClassId(
  companyId: string,
  value: FormDataEntryValue | string | null | undefined,
): Promise<string | null> {
  const id = String(value ?? "").trim();
  if (!id) return null;
  const found = await prisma.class.findFirst({
    where: { id, companyId },
    select: { id: true },
  });
  if (!found) throw new PostingError("Class not found in this company");
  return found.id;
}

/** Name a class the way the rest of the app names things: trimmed, non-empty. */
function cleanName(name: string): string {
  const value = name.trim().replace(/\s+/g, " ");
  if (!value) throw new PostingError("A class needs a name");
  if (value.length > 80) throw new PostingError("That name is too long for a class");
  return value;
}

export async function createClass(input: {
  companyId: string;
  name: string;
  code?: string | null;
  description?: string | null;
}) {
  const name = cleanName(input.name);
  const code = input.code?.trim().toUpperCase() || null;

  const clash = await prisma.class.findFirst({
    where: { companyId: input.companyId, name },
    select: { id: true },
  });
  if (clash) throw new PostingError(`This book already has a class called ${name}`);

  return prisma.class.create({
    data: {
      companyId: input.companyId,
      name,
      code,
      description: input.description?.trim() || null,
    },
  });
}

export async function updateClass(input: {
  companyId: string;
  classId: string;
  name: string;
  code?: string | null;
  description?: string | null;
  isActive: boolean;
}) {
  const existing = await prisma.class.findFirst({
    where: { id: input.classId, companyId: input.companyId },
    select: { id: true },
  });
  if (!existing) throw new PostingError("Class not found in this company");

  const name = cleanName(input.name);
  const clash = await prisma.class.findFirst({
    where: { companyId: input.companyId, name, id: { not: input.classId } },
    select: { id: true },
  });
  if (clash) throw new PostingError(`This book already has a class called ${name}`);

  return prisma.class.update({
    where: { id: input.classId },
    data: {
      name,
      code: input.code?.trim().toUpperCase() || null,
      description: input.description?.trim() || null,
      isActive: input.isActive,
    },
  });
}

/** How much is coded to a class, so the list can say what retiring one touches. */
export async function classUsage(companyId: string, classId: string) {
  const [journalLines, invoiceLines, expenseLines, salesOrderLines, purchaseOrderLines] =
    await Promise.all([
      prisma.journalLine.count({ where: { classId, entry: { companyId } } }),
      prisma.invoiceLine.count({ where: { classId, invoice: { companyId } } }),
      prisma.expenseLine.count({ where: { classId, expense: { companyId } } }),
      prisma.salesOrderLine.count({ where: { classId, salesOrder: { companyId } } }),
      prisma.purchaseOrderLine.count({ where: { classId, purchaseOrder: { companyId } } }),
    ]);
  return {
    journalLines,
    documentLines: invoiceLines + expenseLines + salesOrderLines + purchaseOrderLines,
  };
}

/**
 * Every class id on a document belongs to this company, or nothing is written.
 *
 * The posting function checks this too, but a document's own lines are written
 * before it posts: without this the foreign key catches a borrowed id and the
 * person sees a database error instead of a sentence. Takes the caller's
 * transaction so the check and the write cannot be separated.
 */
export async function assertClasses(
  tx: Prisma.TransactionClient,
  companyId: string,
  ids: (string | null | undefined)[],
): Promise<void> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return;

  const found = await tx.class.findMany({
    where: { id: { in: wanted }, companyId },
    select: { id: true },
  });
  if (found.length !== wanted.length) {
    throw new PostingError("A class on one of these lines is not in this company");
  }
}

/**
 * The class ids a document form submitted, one per line, checked in one query.
 *
 * The document editors name the field `line-<n>-classId` and leave it out
 * entirely on a book with no classes, so an all-null answer is the normal one.
 */
export async function classIdsFromForm(
  companyId: string,
  formData: FormData,
  lineCount: number,
): Promise<(string | null)[]> {
  const raw = Array.from({ length: Math.max(0, lineCount) }, (_, index) => {
    const value = String(formData.get(`line-${index}-classId`) ?? "").trim();
    return value || null;
  });
  await assertClasses(prisma, companyId, raw);
  return raw;
}
