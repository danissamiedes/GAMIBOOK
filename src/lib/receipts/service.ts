import type { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ConfigurationError, PostingError } from "@/lib/errors";
import { money, toCents } from "@/lib/money";
import { accountingDate } from "@/lib/ledger/post";
import { isSupportedCurrency } from "@/lib/currency";
import { storage, storageKeys, withStorage } from "@/lib/storage";
import { writeAudit } from "@/lib/audit";
import { recordExpense } from "@/lib/payables/expenses";
import type { ExpenseLineInput } from "@/lib/payables/expense-lines";
import { safeExternalUrl } from "@/lib/links";
import { readReceipt, readableType, READABLE_TYPES } from "./extract";
import {
  DriveError,
  driveConfigured,
  inboxFolderId,
  renameInDrive,
  uploadToDrive,
} from "@/lib/google/drive";

/**
 * The receipt inbox (SPEC §8.2 extension).
 *
 * A photo arrives, is read, and waits. Approving it is what creates the
 * expense and posts it — the queue itself touches no account, which is the
 * whole reason it is a separate table rather than a draft expense.
 */

export const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;

export async function uploadReceipt(input: {
  companyId: string;
  userId: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}) {
  if (input.bytes.byteLength === 0) throw new PostingError("That file is empty");
  if (input.bytes.byteLength > MAX_RECEIPT_BYTES) {
    throw new PostingError(
      `That file is ${(input.bytes.byteLength / 1024 / 1024).toFixed(1)} MB. The limit is 8 MB — most phones can be told to send a smaller photo, and a scanner to use a lower resolution.`,
    );
  }
  if (!readableType(input.mimeType)) {
    throw new PostingError(
      `A ${input.mimeType || "file of that kind"} cannot be read. Upload one of: ${READABLE_TYPES.join(", ")}.`,
    );
  }

  const receipt = await prisma.receiptUpload.create({
    data: {
      companyId: input.companyId,
      // A placeholder until the id exists to name the key with; replaced below.
      fileKey: "",
      filename: input.filename.slice(0, 200),
      mimeType: input.mimeType,
      byteSize: input.bytes.byteLength,
      uploadedByUserId: input.userId,
    },
  });

  const fileKey = storageKeys.receiptInbox(input.companyId, receipt.id, input.filename);
  await withStorage("upload", () => storage().put(fileKey, input.bytes, input.mimeType));

  return prisma.receiptUpload.update({ where: { id: receipt.id }, data: { fileKey } });
}

/**
 * Read a pending receipt and record what came back.
 *
 * A failure is stored on the row rather than thrown away: the photo is still
 * in the queue, still approvable by hand, and the reason it could not be read
 * is on the screen next to it.
 */
export async function extractReceipt(companyId: string, receiptId: string) {
  const receipt = await prisma.receiptUpload.findFirst({
    where: { id: receiptId, companyId },
  });
  if (!receipt) throw new PostingError("Receipt not found in this company");
  if (receipt.status === "APPROVED") {
    throw new PostingError("This receipt has already been entered");
  }

  const bytes = await receiptBytes(receipt);

  try {
    const reading = await readReceipt({ bytes, mimeType: receipt.mimeType });
    const total = reading.total ? money(reading.total) : null;

    return await prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        status: "READY",
        readDate: reading.date ? accountingDate(new Date(`${reading.date}T00:00:00Z`)) : null,
        readAmount: total && total.greaterThan(0) ? toCents(total) : null,
        readCurrency:
          reading.currency && isSupportedCurrency(reading.currency.toUpperCase())
            ? reading.currency.toUpperCase()
            : null,
        readVendorName: reading.vendorName?.slice(0, 200) ?? null,
        readDescription: reading.description?.slice(0, 200) ?? null,
        readConfidence: reading.confidence,
        readError: reading.isReceipt ? null : "This does not look like a receipt.",
        readAt: new Date(),
      },
    });
  } catch (thrown) {
    // A configuration problem is the operator's and should not be written onto
    // every row as though the photo were at fault.
    if (thrown instanceof ConfigurationError) throw thrown;
    return prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        status: "READY",
        readError: thrown instanceof Error ? thrown.message.slice(0, 300) : "Could not read this file",
        readAt: new Date(),
      },
    });
  }
}

/**
 * File a receipt into the company's own Google Drive folder.
 *
 * Why GAMIBOOK does the filing rather than watching a folder somebody drops
 * files into: its Google access is `drive.file`, the narrow scope, which can
 * see only files this app created itself. Reading a folder's other contents
 * would mean a scope Google treats as restricted — a yearly security
 * assessment, and read of the entire Drive rather than one folder. Filing the
 * copy from here gets the same result through the door that is already open:
 * one folder per company, a link on every row, and nothing granted that
 * wasn't already.
 *
 * The copy is a convenience, never the record. What gets attached to the
 * expense is the file in this app's own storage, so a receipt survives
 * somebody tidying the Drive folder, and a book with no Google connection
 * works exactly as before with no link on the row.
 *
 * Returns the row as it now stands. A failure is written to `driveError`
 * rather than thrown: the receipt is uploaded, read and recordable, and the
 * only thing missing is a shortcut.
 */
export async function fileReceiptToDrive(
  companyId: string,
  receiptId: string,
  settled?: { date?: Date | null; vendorName?: string | null },
) {
  const receipt = await prisma.receiptUpload.findFirst({
    where: { id: receiptId, companyId },
  });
  if (!receipt) throw new PostingError("Receipt not found in this company");
  // Already filed. Uploading a second copy would litter the folder with
  // duplicates of the same receipt, which is the exact thing the queue is
  // meant to prevent.
  if (receipt.driveFileId) return receipt;

  if (!driveConfigured()) {
    return prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        driveError:
          "Google is not configured for this deployment, so receipts are not copied to Drive.",
      },
    });
  }

  try {
    const company = await prisma.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { name: true },
    });
    const folderId = await inboxFolderId(companyId, company.name);
    const filed = await uploadToDrive({
      companyId,
      folderId,
      // Named so the folder is readable on its own: the date the receipt bears
      // sorts a year of paperwork far better than the phone's IMG_4471.
      filename: receiptDriveName(receipt, settled),
      mimeType: receipt.mimeType,
      bytes: await receiptBytes(receipt),
    });

    return await prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        driveFileId: filed.fileId,
        driveViewUrl: filed.viewUrl,
        driveFiledAt: new Date(),
        driveError: null,
      },
    });
  } catch (thrown) {
    // A transient Drive failure says so, because the nightly sweep will try
    // again and the row should not read as permanently broken in the meantime.
    const transient = thrown instanceof DriveError && thrown.transient;
    const message = thrown instanceof Error ? thrown.message : "Could not file this to Drive";
    return prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        driveError: `${transient ? "Drive was busy — this will be tried again. " : ""}${message}`.slice(
          0,
          300,
        ),
      },
    });
  }
}

/**
 * What the copy is called in Drive: `YYYY-MM-DD_Vendor Name.jpg`.
 *
 * Date first so a year of paperwork sorts chronologically in the folder, then
 * who it was with, then the original filename's extension so the file still
 * opens in the right thing.
 *
 * Both halves can be missing and are filled in from the best thing available.
 * At upload that is whatever the reader made of the picture; when somebody
 * presses Record it is what they actually recorded, which is why the file is
 * renamed then. A receipt with nothing to go on keeps its own filename: a
 * guessed name is worse than an unhelpful one, and `1970-01-01_Unknown.jpg`
 * is a lie that sorts to the top of the folder.
 */
export function receiptDriveName(receipt: {
  filename: string;
  readDate: Date | null;
  readVendorName: string | null;
}, override?: { date?: Date | null; vendorName?: string | null }): string {
  const extension = receipt.filename.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? "";
  const date = override?.date ?? receipt.readDate;
  const vendor = (override?.vendorName ?? receipt.readVendorName)?.trim() || null;
  if (!date && !vendor) return receipt.filename.slice(0, 200);

  const parts = [date ? date.toISOString().slice(0, 10) : null, vendor].filter(Boolean);
  // Slashes would make Drive read the name as a path, and a run of spaces
  // round the underscore reads as a typo rather than a separator.
  const name = parts.join("_").replace(/[\\/]/g, "-").replace(/\s+/g, " ").trim();
  return `${name.slice(0, 180)}${extension}`;
}

/**
 * Settle the name of the Drive copy once a receipt has been dealt with.
 *
 * Called when it becomes an expense and when it is rejected, because both are
 * moments when somebody has decided what the thing is — and a folder named
 * after decisions is worth more than one named after guesses.
 *
 * Files it first if it never got there (the upload-time attempt failed, or
 * Google was connected only afterwards), so Record is also the last chance for
 * a receipt to reach Drive at all. Never throws: the expense is recorded and
 * the ledger is right whatever Google says, and the reason lands on the row.
 */
export async function nameReceiptInDrive(
  companyId: string,
  receiptId: string,
  settled: { date?: Date | null; vendorName?: string | null },
) {
  const receipt = await prisma.receiptUpload.findFirst({
    where: { id: receiptId, companyId },
  });
  if (!receipt) return null;

  if (!receipt.driveFileId) {
    const filed = await fileReceiptToDrive(companyId, receiptId, settled);
    return filed;
  }

  const name = receiptDriveName(receipt, settled);
  try {
    await renameInDrive({ companyId, fileId: receipt.driveFileId, name });
    return await prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: { driveError: null },
    });
  } catch (thrown) {
    // The copy is still there under its old name, which is the thing that
    // matters; only the label is stale.
    return prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        driveError: `Filed, but could not be renamed: ${
          thrown instanceof Error ? thrown.message : "Drive refused the rename"
        }`.slice(0, 300),
      },
    });
  }
}

/**
 * The image itself.
 *
 * A thin wrapper so the read path and the view route fetch it the same way,
 * and so a storage failure is labelled once rather than at each call site.
 */
export async function receiptBytes(receipt: { fileKey: string }): Promise<Buffer> {
  return withStorage("download", () => storage().get(receipt.fileKey));
}

/**
 * Approve a receipt into a real expense. This is the only step that posts.
 *
 * The figures come from the form, not from the reading: what someone saw and
 * accepted on screen is what gets booked. The reading only decided what the
 * fields were pre-filled with.
 */
export async function approveReceipt(input: {
  companyId: string;
  receiptId: string;
  kind: "DIRECT" | "BILL";
  date: Date;
  /** The accounts it is split across. One line is the common case. */
  lines?: ExpenseLineInput[] | null;
  /** The older single-account shape, still accepted. Ignored with `lines`. */
  amount?: Prisma.Decimal.Value | null;
  currency: string;
  fxRate?: Prisma.Decimal.Value;
  description: string;
  expenseAccountId?: string | null;
  paymentAccountId?: string | null;
  vendorId?: string | null;
  dueDate?: Date | null;
  reference?: string | null;
  /** Where the file can be seen, if it lives somewhere else too. */
  fileUrl?: string | null;
  userId: string;
  role?: Role | null;
}) {
  const receipt = await prisma.receiptUpload.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
  });
  if (!receipt) throw new PostingError("Receipt not found in this company");
  if (receipt.status === "APPROVED") {
    throw new PostingError("This receipt has already been entered");
  }

  const { expense } = await recordExpense({
    companyId: input.companyId,
    kind: input.kind,
    vendorId: input.vendorId ?? null,
    date: input.date,
    currency: input.currency,
    fxRate: input.fxRate,
    // Lines when the form sent them, the single account when an older caller
    // did. `readExpenseLines` has taken both shapes since bills grew a split.
    lines: input.lines ?? undefined,
    amount: input.amount ?? undefined,
    expenseAccountId: input.expenseAccountId ?? undefined,
    paymentAccountId: input.paymentAccountId,
    dueDate: input.dueDate,
    description: input.description,
    // A receipt that nobody gave a number to is still a document: its own id
    // is the reference, so the expense can be traced to the photo it came
    // from (SPEC §7.1).
    reference: input.reference?.trim() || `RCPT-${receipt.id.slice(-6).toUpperCase()}`,
    // The photo becomes the expense's receipt, so the document and its
    // evidence stay together without a second copy. A typed-in link is kept
    // alongside it rather than instead of it — they answer different
    // questions, and one is not a substitute for the other.
    receiptFileKey: receipt.fileKey,
    // The Drive copy, unless somebody typed a different link on the form. The
    // link is how a reviewer gets back to the original from the expense, and
    // having filed the copy there it would be perverse to make them paste it.
    receiptUrl: safeExternalUrl(input.fileUrl ?? receipt.driveViewUrl),
    userId: input.userId,
    role: input.role,
  });

  const approved = await prisma.receiptUpload.update({
    where: { id: receipt.id },
    data: { status: "APPROVED", expenseId: expense.id },
  });

  // Now that it is settled, the copy in Drive is named after what was
  // recorded rather than after what a model guessed off the picture. Filed
  // here if it never made it, so Record is the last chance it gets.
  const named = await nameReceiptInDrive(input.companyId, receipt.id, {
    date: input.date,
    vendorName: await vendorNameFor(input.companyId, input.vendorId),
  });

  await writeAudit({
    companyId: input.companyId,
    userId: input.userId,
    action: "receipt.approved",
    entityType: "ReceiptUpload",
    entityId: receipt.id,
    summary: `${money(input.amount).toFixed(2)} ${input.currency} — ${input.description}`,
    data: { expenseId: expense.id, kind: input.kind },
  });

  return { receipt: named ?? approved, expense };
}

/** Out of the queue, still on file. Nothing is deleted. */
export async function dismissReceipt(input: {
  companyId: string;
  receiptId: string;
  reason?: string | null;
  userId: string;
}) {
  const receipt = await prisma.receiptUpload.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
  });
  if (!receipt) throw new PostingError("Receipt not found in this company");
  if (receipt.status === "APPROVED") {
    throw new PostingError(
      "This receipt is already an expense. Edit or void the expense instead.",
    );
  }

  const dismissed = await prisma.receiptUpload.update({
    where: { id: receipt.id },
    data: {
      status: "DISMISSED",
      dismissedAt: new Date(),
      dismissedReason: input.reason?.slice(0, 200) ?? null,
    },
  });

  // Rejected is a decision too, and the folder should say so rather than
  // keeping whatever provisional name the upload gave it. Nothing was
  // recorded, so the best available date and vendor are the ones that were
  // read off the file.
  const named = await nameReceiptInDrive(input.companyId, receipt.id, {});

  await writeAudit({
    companyId: input.companyId,
    userId: input.userId,
    action: "receipt.dismissed",
    entityType: "ReceiptUpload",
    entityId: receipt.id,
    summary: input.reason ?? null,
  });

  return named ?? dismissed;
}

/**
 * The vendor's name as the books have it, for naming the Drive copy.
 *
 * The books' name, not the one read off the receipt: the folder should agree
 * with the ledger, and "MERALCO ELECTRIC COMPANY" on a till roll is the same
 * party as "Meralco" in the vendor list.
 */
async function vendorNameFor(companyId: string, vendorId?: string | null) {
  if (!vendorId) return null;
  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, companyId },
    select: { name: true },
  });
  return vendor?.name ?? null;
}

/** Back into the queue after a dismissal. */
export async function restoreReceipt(companyId: string, receiptId: string) {
  const receipt = await prisma.receiptUpload.findFirst({
    where: { id: receiptId, companyId, status: "DISMISSED" },
  });
  if (!receipt) throw new PostingError("Dismissed receipt not found in this company");
  return prisma.receiptUpload.update({
    where: { id: receipt.id },
    data: { status: receipt.readAt ? "READY" : "PENDING", dismissedAt: null, dismissedReason: null },
  });
}
