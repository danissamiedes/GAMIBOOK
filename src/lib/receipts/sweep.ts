import { prisma } from "@/lib/db";
import { readerConfigured } from "./extract";
import { extractReceipt, fileReceiptToDrive } from "./service";

/**
 * The safety net behind the receipt queue (SPEC §8.2 extension).
 *
 * Uploading already reads the file and files it to Drive, so on a good day
 * this finds nothing. It exists for the bad day: the reader was briefly down,
 * Drive answered 503, a book's Google connection had lapsed and has since been
 * reconnected, or `ANTHROPIC_API_KEY` was only set this afternoon and
 * yesterday's uploads are still unread.
 *
 * It posts nothing and decides nothing. Reading fills in suggestions on a row
 * somebody still has to press Record on, and filing puts a copy in a folder.
 * A run that fails entirely costs a queue some links, not a set of books.
 *
 * Why it is not gated to midnight: a cut-off matters when it is what makes new
 * work visible, and here nothing waits for it — a receipt uploaded at two in
 * the afternoon is read and reviewable at two in the afternoon. Running hourly
 * means a Drive failure is retried within the hour instead of at midnight,
 * which is strictly better for the one thing this job is for.
 */

/** How many receipts one pass will work on, per company. */
const PER_COMPANY = 25;

/**
 * How far back to look. A receipt that has failed for a month is not going to
 * start working, and retrying it nightly for ever is a bill nobody asked for.
 * The row still says what went wrong and still has a File to Drive button.
 */
const RETRY_DAYS = 7;

export type SweepResult = {
  companyId: string;
  read: number;
  filed: number;
};

export async function runReceiptSweep(): Promise<SweepResult[]> {
  const since = new Date(Date.now() - RETRY_DAYS * 24 * 60 * 60 * 1000);
  const reads = readerConfigured();

  // Only companies with something to do, so a deployment with fifty books and
  // one straggler does one company's work rather than fifty empty passes.
  const candidates = await prisma.receiptUpload.findMany({
    where: {
      createdAt: { gte: since },
      status: { in: ["PENDING", "READY"] },
      OR: [
        // Never read. With the reader off these are left alone — there is
        // nothing to try, and marking them tried would be a lie.
        ...(reads ? [{ status: "PENDING" as const }] : []),
        // Uploaded but never filed. A row that failed permanently keeps its
        // reason and is retried while it is inside the window; beyond it, the
        // button on the row is the way back.
        { driveFileId: null },
      ],
    },
    select: { id: true, companyId: true, status: true, driveFileId: true },
    orderBy: { createdAt: "asc" },
    take: PER_COMPANY * 20,
  });

  const byCompany = new Map<string, typeof candidates>();
  for (const receipt of candidates) {
    const list = byCompany.get(receipt.companyId) ?? [];
    if (list.length >= PER_COMPANY) continue;
    list.push(receipt);
    byCompany.set(receipt.companyId, list);
  }

  const results: SweepResult[] = [];
  for (const [companyId, receipts] of byCompany) {
    let read = 0;
    let filed = 0;
    for (const receipt of receipts) {
      if (reads && receipt.status === "PENDING") {
        try {
          await extractReceipt(companyId, receipt.id);
          read += 1;
        } catch (error) {
          // One unreadable file must not stop the rest of the company's queue,
          // and `extractReceipt` already writes the reason onto the row for
          // anything that is the file's fault rather than the deployment's.
          console.error(`[receipt-sweep] read ${receipt.id} failed`, error);
        }
      }
      if (!receipt.driveFileId) {
        // Never throws — it records its own failure on the row.
        const after = await fileReceiptToDrive(companyId, receipt.id);
        if (after.driveFileId) filed += 1;
      }
    }
    results.push({ companyId, read, filed });
  }

  return results;
}
