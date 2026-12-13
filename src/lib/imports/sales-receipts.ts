import type { PaymentMethod, Prisma } from "@prisma/client";
import { APP_NAME } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { storage, storageKeys } from "@/lib/storage";
import { writeAudit } from "@/lib/audit";
import { PostingError } from "@/lib/errors";
import { money, type Money } from "@/lib/money";
import { computeLine, deleteDraftInvoice, issueInvoice, recalculateTotals } from "@/lib/invoices/service";
import { recordPayment } from "@/lib/invoices/payments";
import {
  SALES_RECEIPT_IMPORT_COLUMNS,
  salesReceiptColumnFor,
  normaliseHeader,
  type SalesReceiptColumnKey,
} from "./sales-receipt-columns";
import { hashFile, parseSheetAmount } from "./expenses";
import { readWorkbook } from "./parse";
import { parseSheetDate } from "./validate";

/**
 * Importing a month of sales receipts from a spreadsheet (SPEC §8.3).
 *
 * A sales receipt is a sale that was paid on the spot: nothing was invoiced
 * first and nothing ever sat in receivables. The shape of the import is the
 * expense import's — upload, map the sheet's categories once, review, commit
 * in resumable chunks — because it is the same job from the other side.
 *
 * **Each row becomes an invoice and the payment that settles it**, dated the
 * same day, rather than a bare journal entry crediting income and debiting
 * cash. The entry would be a correct posting and the wrong record: the sale
 * would have no document number, would not appear in Sales by customer (which
 * reads invoices, not the ledger), and could not be shown to the customer who
 * paid. Posting it as an invoice settled the same day costs three writes per
 * row and makes the receipt a document like any other sale.
 *
 * The consequences, each of which the code below has to honour:
 *
 * **It must say who paid.** An invoice has a customer, so the column is
 * required and a blank cell stops its row. An unfamiliar *name*, by contrast,
 * is simply created: a walk-in customer is a fact about the sale, not a
 * decision to weigh, and holding the row back would help nobody.
 *
 * **There is nothing to fall due.** The invoice is dated and due the same day
 * and is issued and settled before the row is finished, so it never shows as
 * receivable and never appears in an aging report.
 *
 * **One deposit account covers the file.** The sheet does not say where the
 * money went, so the review screen asks once, as the expense import asks what
 * each row was paid from.
 */

export type SalesReceiptIssue = {
  column: SalesReceiptColumnKey | "row";
  message: string;
  severity: "error" | "warning";
  /**
   * The two problems the preview exists to solve. Neither is a broken row:
   * one is a category nobody has mapped yet, the other a name somebody has
   * chosen not to create. Counting either as damage would tell somebody their
   * file was unusable at the moment they were about to make it usable.
   */
  code?: "unmappedAccount" | "unknownCustomer";
};

/** One row of the sheet, understood as far as it can be. */
export type SalesReceiptRow = {
  rowNumber: number;
  raw: Record<string, unknown>;
  values: Partial<Record<SalesReceiptColumnKey, unknown>>;
  issues: SalesReceiptIssue[];
  planned: {
    date: Date;
    amount: Money;
    description: string;
    reference: string;
    receiptUrl: string | null;
    /** What the sheet called it, before mapping. */
    category: string;
    accountId: string;
    accountLabel: string;
    customerName: string;
    customerId: string | null;
    /** True when committing would have to create the customer. */
    customerIsNew: boolean;
  } | null;
};

export type SalesReceiptSheet = {
  sheetName: string;
  sheetNames: string[];
  headers: string[];
  unmatchedHeaders: string[];
  missingRequired: SalesReceiptColumnKey[];
  rows: {
    rowNumber: number;
    raw: Record<string, unknown>;
    values: Partial<Record<SalesReceiptColumnKey, unknown>>;
  }[];
};

/** Read the workbook and label its columns, with no opinion about contents. */
export async function readSalesReceiptSheet(options: {
  bytes: Buffer;
  fileName: string;
  sheetName?: string | null;
}): Promise<SalesReceiptSheet> {
  const sheet = await readWorkbook(options);

  const mapping = new Map<SalesReceiptColumnKey, string>();
  const unmatched: string[] = [];
  for (const header of sheet.headers) {
    if (!header) continue;
    const column = salesReceiptColumnFor(header);
    if (column && !mapping.has(column.key)) mapping.set(column.key, header);
    else if (!column) unmatched.push(header);
  }

  const missingRequired = SALES_RECEIPT_IMPORT_COLUMNS.filter(
    (column) => column.required && !mapping.has(column.key),
  ).map((column) => column.key);

  return {
    sheetName: sheet.sheetName,
    sheetNames: sheet.sheetNames,
    headers: sheet.headers.filter(Boolean),
    unmatchedHeaders: unmatched,
    missingRequired,
    rows: sheet.rows.map((row) => {
      const values: Partial<Record<SalesReceiptColumnKey, unknown>> = {};
      for (const [key, header] of mapping) values[key] = row.raw[header] ?? null;
      return { rowNumber: row.rowNumber, raw: row.raw, values };
    }),
  };
}

const text = (value: unknown): string =>
  value === null || value === undefined ? "" : String(value).trim();

const normaliseName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

export type SalesReceiptValidation = {
  rows: SalesReceiptRow[];
  /** Every distinct ACCOUNT value in the sheet, with what it resolves to. */
  categories: {
    category: string;
    rowCount: number;
    accountId: string | null;
    accountLabel: string | null;
  }[];
  /** Names in the sheet that are not customers yet, with how many rows each. */
  newCustomers: { name: string; rowCount: number }[];
  /** Rows ready to post right now. */
  validCount: number;
  /** Rows that would be ready once the categories are mapped. */
  mappableCount: number;
  /** The sheet's own total: everything but the genuinely broken rows. */
  total: Money;
  /** Rows with something wrong that mapping will not fix. */
  errorCount: number;
};

/**
 * Work out what each row means, and what is wrong with it.
 *
 * `accountMap` is the mapping chosen in the preview, keyed by the sheet's own
 * category text, and is consulted before the account's own name and aliases so
 * that a correction made in the preview beats whatever was saved last time.
 *
 * `createCustomers` defaults to true, which is the point of the note at the
 * top of the file: a walk-in is a fact about the sale, not a decision to
 * weigh. The list of new names exists so somebody can spot the spelling
 * mistake that is about to make a second customer — and untick the box, which
 * is what sets this false and holds those rows behind.
 */
export async function validateSalesReceiptRows(options: {
  companyId: string;
  rows: {
    rowNumber: number;
    raw: Record<string, unknown>;
    values: Partial<Record<SalesReceiptColumnKey, unknown>>;
  }[];
  dateFormat?: "MDY" | "DMY" | "ISO";
  accountMap?: Record<string, string>;
  /** False holds back rows whose customer does not exist yet. Default true. */
  createCustomers?: boolean;
}): Promise<SalesReceiptValidation> {
  const [accounts, customers] = await Promise.all([
    prisma.account.findMany({
      where: { companyId: options.companyId, isActive: true },
      select: { id: true, code: true, name: true, type: true, importAliases: true },
    }),
    prisma.customer.findMany({
      where: { companyId: options.companyId },
      select: { id: true, name: true, isActive: true },
    }),
  ]);

  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const accountByKey = new Map<string, (typeof accounts)[number]>();
  for (const account of accounts) {
    accountByKey.set(normaliseName(account.name), account);
    accountByKey.set(normaliseName(account.code), account);
    accountByKey.set(normaliseName(`${account.code} ${account.name}`), account);
    for (const alias of account.importAliases) accountByKey.set(normaliseName(alias), account);
  }

  // A customer has no import aliases of its own, so the name is matched as it
  // is written, ignoring case and runs of spaces. Active ones win: an archived
  // customer with the same name should not quietly collect new sales.
  const customerByKey = new Map<string, (typeof customers)[number]>();
  for (const customer of customers) {
    const key = normaliseName(customer.name);
    const existing = customerByKey.get(key);
    if (!existing || (!existing.isActive && customer.isActive)) customerByKey.set(key, customer);
  }

  const rows: SalesReceiptRow[] = [];
  const categories = new Map<
    string,
    { rowCount: number; accountId: string | null; accountLabel: string | null }
  >();
  const newCustomers = new Map<string, number>();
  let total = money(0);

  for (const row of options.rows) {
    const issues: SalesReceiptIssue[] = [];
    const value = (key: SalesReceiptColumnKey) => text(row.values[key]);

    // A sheet kept by hand has blank lines and the odd subtotal. A row with
    // nothing in it is skipped silently rather than reported as broken.
    const isEmpty = SALES_RECEIPT_IMPORT_COLUMNS.every((column) => !value(column.key));
    if (isEmpty) continue;

    const date = parseSheetDate(row.values.date, options.dateFormat ?? "MDY");
    if (!value("date")) issues.push({ column: "date", message: "No date", severity: "error" });
    else if (!date) {
      issues.push({
        column: "date",
        message: `"${value("date")}" is not a date this can read`,
        severity: "error",
      });
    }

    const description = value("description");
    if (!description) {
      issues.push({ column: "description", message: "No description", severity: "error" });
    }

    // The receipt number is the document's reference and goes on both the
    // sale and the payment that settles it. A row with no NUM is rejected
    // here rather than halfway through the commit.
    if (!value("num")) {
      issues.push({
        column: "num",
        message: "No receipt number — fill in NUM and upload again",
        severity: "error",
      });
    }

    const amount = parseSheetAmount(row.values.amount);
    if (!value("amount")) {
      issues.push({ column: "amount", message: "No amount", severity: "error" });
    } else if (!amount) {
      issues.push({
        column: "amount",
        message: `"${value("amount")}" is not a number`,
        severity: "error",
      });
    } else if (amount.lessThanOrEqualTo(0)) {
      // The ledger refuses it anyway; saying so here beats a failed commit.
      issues.push({
        column: "amount",
        message: "A receipt must be more than zero. A refund is recorded separately.",
        severity: "error",
      });
    }

    // --- the sheet's category, mapped to a real income account -----------
    const category = value("account");
    let account: { id: string; code: string; name: string } | null = null;
    if (!category) {
      issues.push({ column: "account", message: "No account", severity: "error" });
    } else {
      const mapped =
        options.accountMap?.[category] ?? options.accountMap?.[normaliseName(category)];
      const resolved = mapped ? accountById.get(mapped) : accountByKey.get(normaliseName(category));
      if (resolved) account = resolved;
      else {
        issues.push({
          column: "account",
          message: `No account matches "${category}" — choose one above`,
          severity: "error",
          code: "unmappedAccount",
        });
      }
    }
    if (category) {
      const seen = categories.get(category) ?? {
        rowCount: 0,
        accountId: null,
        accountLabel: null,
      };
      seen.rowCount += 1;
      if (account) {
        seen.accountId = account.id;
        seen.accountLabel = `${account.code} ${account.name}`;
      }
      categories.set(category, seen);
    }

    // --- who paid ---------------------------------------------------------
    //
    // Required, because the sale is recorded as an invoice and an invoice has
    // a customer. A name nobody recognises is created as the import runs; a
    // blank cell is not, because there is nothing to create it from.
    const customerName = value("customer");
    const customer = customerName ? customerByKey.get(normaliseName(customerName)) : undefined;
    if (!customerName) {
      issues.push({
        column: "customer",
        message: "No customer — a receipt has to say who paid",
        severity: "error",
      });
    } else if (!customer) {
      newCustomers.set(customerName, (newCustomers.get(customerName) ?? 0) + 1);
      if (options.createCustomers === false) {
        issues.push({
          column: "customer",
          message: `"${customerName}" is not a customer yet — tick the box to create them`,
          severity: "error",
          code: "unknownCustomer",
        });
      }
    }

    const errors = issues.filter((issue) => issue.severity === "error");
    const blocked = errors.length > 0;
    // Waiting on a mapping is not the same as being wrong, so such a row still
    // counts towards the file's total and towards what is about to import.
    const onlyPending =
      blocked &&
      errors.every(
        (issue) => issue.code === "unmappedAccount" || issue.code === "unknownCustomer",
      );
    if ((!blocked || onlyPending) && amount && amount.greaterThan(0)) total = total.plus(amount);

    rows.push({
      rowNumber: row.rowNumber,
      raw: row.raw,
      values: row.values,
      issues,
      planned:
        blocked || !date || !amount || !account || !customerName
          ? null
          : {
              date,
              amount,
              description,
              reference: value("num"),
              receiptUrl: value("fileLink") || null,
              category,
              accountId: account.id,
              accountLabel: `${account.code} ${account.name}`,
              customerName,
              customerId: customer?.id ?? null,
              customerIsNew: !customer,
            },
    });
  }

  const realError = (row: SalesReceiptRow) =>
    row.issues.some(
      (issue) =>
        issue.severity === "error" &&
        issue.code !== "unmappedAccount" &&
        issue.code !== "unknownCustomer",
    );

  return {
    rows,
    categories: [...categories.entries()]
      .map(([category, seen]) => ({ category, ...seen }))
      .sort((a, b) => b.rowCount - a.rowCount),
    newCustomers: [...newCustomers.entries()]
      .map(([name, rowCount]) => ({ name, rowCount }))
      .sort((a, b) => b.rowCount - a.rowCount || a.name.localeCompare(b.name)),
    total,
    validCount: rows.filter((row) => row.planned).length,
    mappableCount: rows.filter((row) => row.planned || !realError(row)).length,
    errorCount: rows.filter(realError).length,
  };
}

export type StagedSalesReceiptBatch = {
  batchId: string;
  sheet: SalesReceiptSheet;
  validation: SalesReceiptValidation;
  duplicateOf: { id: string; uploadedAt: Date; createdCount: number } | null;
};

export async function stageSalesReceiptImport(options: {
  companyId: string;
  fileName: string;
  bytes: Buffer;
  sheetName?: string | null;
  dateFormat?: "MDY" | "DMY" | "ISO";
  userId?: string | null;
}): Promise<StagedSalesReceiptBatch> {
  const sheet = await readSalesReceiptSheet({
    bytes: options.bytes,
    fileName: options.fileName,
    sheetName: options.sheetName,
  });

  if (sheet.missingRequired.length > 0) {
    throw new PostingError(
      `That sheet is missing required columns: ${sheet.missingRequired
        .map(
          (key) => SALES_RECEIPT_IMPORT_COLUMNS.find((column) => column.key === key)?.header ?? key,
        )
        .join(", ")}.`,
    );
  }
  if (sheet.rows.length === 0) throw new PostingError("That sheet has no data rows.");

  const fileHash = hashFile(options.bytes);
  // Re-importing the same file is warned about loudly, not blocked: a
  // corrected sheet is a legitimate second run.
  const previous = await prisma.importBatch.findFirst({
    where: {
      companyId: options.companyId,
      kind: "SALES_RECEIPT",
      fileHash,
      status: "COMMITTED",
    },
    orderBy: { uploadedAt: "desc" },
    select: { id: true, uploadedAt: true, createdCount: true },
  });

  const validation = await validateSalesReceiptRows({
    companyId: options.companyId,
    rows: sheet.rows,
    dateFormat: options.dateFormat,
  });

  const batch = await prisma.importBatch.create({
    data: {
      companyId: options.companyId,
      kind: "SALES_RECEIPT",
      status: "PARSED",
      fileName: options.fileName,
      fileHash,
      sheetName: sheet.sheetName,
      rowCount: validation.rows.length,
      uploadedByUserId: options.userId ?? null,
      rows: {
        create: validation.rows.map((row) => ({
          rowNumber: row.rowNumber,
          rawJson: row.raw as Prisma.InputJsonValue,
          parsedJson: row.planned
            ? ({
                date: row.planned.date.toISOString(),
                amount: row.planned.amount.toString(),
                description: row.planned.description,
                category: row.planned.category,
                accountLabel: row.planned.accountLabel,
                customerName: row.planned.customerName,
              } as Prisma.InputJsonValue)
            : undefined,
          status: row.issues.some((issue) => issue.severity === "error")
            ? "ERROR"
            : row.issues.some((issue) => issue.severity === "warning")
              ? "WARNING"
              : "VALID",
          issues: row.issues as unknown as Prisma.InputJsonValue,
        })),
      },
    },
  });

  // The original file is kept: a batch must be able to show its source.
  const fileKey = storageKeys.importFile(options.companyId, batch.id, options.fileName);
  await storage().put(fileKey, options.bytes);
  await prisma.importBatch.update({ where: { id: batch.id }, data: { fileKey } });

  return { batchId: batch.id, sheet, validation, duplicateOf: previous };
}

/**
 * How many rows one commit request will attempt before handing back.
 *
 * Smaller than the expense and consultant bill imports' sixty, because a row
 * here is three postings rather than one: the sale, its number, and the
 * payment that settles it. The budget below is the real limit either way —
 * this is only the ceiling on a fast day.
 */
export const COMMIT_CHUNK = 25;

/**
 * How long one request keeps posting before handing back, whatever it has
 * reached by then. The reasoning is the expense import's, and so is the
 * number: a fixed row count is a guess that is wrong on a slow day, and being
 * wrong means the host kills the function mid-file.
 */
export const COMMIT_BUDGET_MS = 45_000;

export type CommitProgress = {
  imported: number;
  remaining: number;
  failed: { rowNumber: number; message: string }[];
  done: boolean;
};

/** A row the ledger refused once; it is not attempted again. */
const POSTING_FAILED = "postingFailed";

function hasPostingFailure(issues: unknown): boolean {
  return (
    Array.isArray(issues) &&
    issues.some(
      (issue) =>
        typeof issue === "object" &&
        issue !== null &&
        (issue as { code?: string }).code === POSTING_FAILED,
    )
  );
}

/**
 * Post a chunk of the batch, and say what is left.
 *
 * Each row becomes an invoice issued and settled on the day of the sale,
 * through the same `issueInvoice` and `recordPayment` the manual screens use —
 * no faster path that could drift from them. The caller keeps calling until
 * `done`, and rows already imported are skipped, so continuing is always safe.
 *
 * A row the ledger refuses — a closed period, most likely — is recorded
 * against its own row and the rest carry on. Three writes means there is a
 * middle to fail in, so each failure is cleaned up as far as it honestly can
 * be: a draft that was never issued is deleted, while a sale that was issued
 * and then could not be paid is left standing and said so, because a posted
 * invoice is an accounting record and is voided deliberately, not swept away
 * by an importer.
 */
export async function commitSalesReceiptChunk(options: {
  companyId: string;
  batchId: string;
  accountMap: Record<string, string>;
  /** False holds back rows whose customer does not exist yet. Default true. */
  createCustomers?: boolean;
  /** Where the money landed. One answer for the whole file. */
  depositAccountId: string;
  method?: PaymentMethod;
  dateFormat?: "MDY" | "DMY" | "ISO";
  userId?: string | null;
  limit?: number;
  /** Stop and hand back after this long. Zero means one row and no more. */
  budgetMs?: number;
}): Promise<CommitProgress> {
  const startedAt = Date.now();
  const budgetMs = options.budgetMs ?? COMMIT_BUDGET_MS;
  const batch = await prisma.importBatch.findFirst({
    where: { id: options.batchId, companyId: options.companyId, kind: "SALES_RECEIPT" },
    include: { rows: { orderBy: { rowNumber: "asc" } } },
  });
  if (!batch) throw new PostingError("Import batch not found in this company");
  if (batch.status === "COMMITTED") throw new PostingError("This batch has already been imported");
  if (batch.status === "DISCARDED") throw new PostingError("This batch was discarded");

  // The book's own currency, for both the sale and the payment, whatever the
  // matched customer's default happens to be: the sheet has no currency
  // column, and an amount written on a receipt somebody handed over is in the
  // money that was handed over. A customer who pays in something else is
  // invoiced on the normal screen, where there is a rate to give.
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: options.companyId },
    select: { baseCurrency: true },
  });
  const currency = company.baseCurrency;

  // Checked once, before any row is attempted: a missing deposit account is
  // the whole file's problem, and finding it out on row one of four hundred
  // is no better than finding it out now.
  const deposit = await prisma.account.findFirst({
    where: { id: options.depositAccountId, companyId: options.companyId, isActive: true },
    select: { id: true },
  });
  if (!deposit) throw new PostingError("Choose the account the money was deposited into");

  // Rows that have not been imported yet, oldest first. A row the ledger has
  // already refused is left out: retrying it at the head of every chunk would
  // spend the whole budget failing in the same way.
  const pending = batch.rows.filter(
    (row) => row.status !== "IMPORTED" && !hasPostingFailure(row.issues),
  );
  const validation = await validateSalesReceiptRows({
    companyId: options.companyId,
    rows: pending.map((row) => ({
      rowNumber: row.rowNumber,
      raw: row.rawJson as Record<string, unknown>,
      values: rawToValues(row.rawJson as Record<string, unknown>),
    })),
    dateFormat: options.dateFormat,
    accountMap: options.accountMap,
    createCustomers: options.createCustomers,
  });

  const ready = validation.rows.filter((row) => row.planned);
  const slice = ready.slice(0, options.limit ?? COMMIT_CHUNK);

  // A customer appears on several rows and must become one record, not
  // several, so each name is looked up once and kept. It happens as the rows
  // are reached rather than up front, so the clock below covers it too.
  const customerIds = new Map<string, string>();
  const customerFor = async (name: string): Promise<string> => {
    const key = normaliseName(name);
    const known = customerIds.get(key);
    if (known) return known;
    const existing = await prisma.customer.findFirst({
      where: { companyId: options.companyId, name },
      orderBy: { isActive: "desc" },
      select: { id: true },
    });
    const customer =
      existing ??
      (await prisma.customer.create({
        // The sheet gives a name and nothing else, which is all a customer
        // needs in order to have bought something. Terms are beside the point
        // for a sale already paid, and the email is filled in if anybody ever
        // has something to send them.
        data: {
          companyId: options.companyId,
          name,
          emails: [],
          defaultCurrency: currency,
        },
        select: { id: true },
      }));
    customerIds.set(key, customer.id);
    return customer.id;
  };

  const failed: CommitProgress["failed"] = [];
  let imported = 0;
  let attempted = 0;

  for (const row of slice) {
    // Always do one row, so a budget of nothing still makes progress and the
    // import cannot stall; after that, stop while there is time left to
    // answer. The caller comes straight back for the next chunk.
    if (attempted > 0 && Date.now() - startedAt >= budgetMs) break;
    attempted += 1;

    const planned = row.planned!;
    let invoiceId: string | null = null;
    let issued = false;

    try {
      const customerId = planned.customerId ?? (await customerFor(planned.customerName));

      // Dated and due the same day, so it is never receivable and never
      // appears in an aging report. The memo carries the receipt number
      // because a draft has no number of its own yet.
      const invoice = await prisma.invoice.create({
        data: {
          companyId: options.companyId,
          customerId,
          issueDate: planned.date,
          dueDate: planned.date,
          currency,
          fxRate: 1,
          memo: `Receipt ${planned.reference}`,
          terms: "Paid on receipt",
          lines: {
            create: [
              {
                lineNumber: 1,
                description: planned.description,
                quantity: 1,
                rate: planned.amount,
                amount: computeLine({ quantity: 1, rate: planned.amount }),
                incomeAccountId: planned.accountId,
              },
            ],
          },
        },
        select: { id: true },
      });
      invoiceId = invoice.id;
      await prisma.$transaction((tx) => recalculateTotals(invoice.id, tx));

      await issueInvoice({
        companyId: options.companyId,
        invoiceId: invoice.id,
        userId: options.userId,
      });
      issued = true;

      await recordPayment({
        companyId: options.companyId,
        customerId,
        date: planned.date,
        amount: planned.amount,
        currency,
        depositAccountId: deposit.id,
        method: options.method ?? "CASH",
        reference: planned.reference,
        notes: planned.receiptUrl ? `Receipt: ${planned.receiptUrl}` : null,
        applications: [{ invoiceId: invoice.id, amountApplied: planned.amount }],
        userId: options.userId,
      });

      await prisma.importRow.updateMany({
        where: { importBatchId: batch.id, rowNumber: row.rowNumber },
        data: { status: "IMPORTED", invoiceId: invoice.id },
      });
      imported += 1;
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);

      // A draft that never got a number posted nothing and is nobody's
      // record, so it goes rather than sitting in the invoice list looking
      // like unfinished work. One that was issued stays: it is a posted
      // document, and the row says plainly that it is unpaid.
      if (invoiceId && !issued) {
        try {
          await deleteDraftInvoice(options.companyId, invoiceId);
          invoiceId = null;
        } catch {
          message = `${message} (a draft invoice was left behind — delete it before trying again)`;
        }
      } else if (invoiceId && issued) {
        message = `${message} — the sale was recorded but not the payment, so it is sitting unpaid`;
      }

      failed.push({ rowNumber: row.rowNumber, message });
      // Written down on the row, both so the rejects file can say why and so
      // the next chunk does not spend its budget on a row that will refuse
      // again for the same reason.
      await prisma.importRow.updateMany({
        where: { importBatchId: batch.id, rowNumber: row.rowNumber },
        data: {
          status: "ERROR",
          invoiceId,
          issues: [
            ...row.issues,
            { column: "amount", message, severity: "error", code: POSTING_FAILED },
          ] as unknown as Prisma.InputJsonValue,
        },
      });
    }
  }

  const remaining = Math.max(0, ready.length - attempted);
  const done = remaining === 0;

  if (done) {
    const importedRows = await prisma.importRow.count({
      where: { importBatchId: batch.id, status: "IMPORTED" },
    });
    await prisma.importBatch.update({
      where: { id: batch.id },
      data: {
        status: "COMMITTED",
        committedAt: new Date(),
        createdCount: importedRows,
        skippedCount: batch.rows.length - importedRows,
      },
    });

    await rememberAccountAliases(options.companyId, options.accountMap);

    await writeAudit({
      companyId: options.companyId,
      userId: options.userId,
      action: "sales_receipt_import.committed",
      entityType: "ImportBatch",
      entityId: batch.id,
      summary: `${importedRows} sales receipts from ${batch.fileName}`,
    });
  }

  return { imported, remaining, failed, done };
}

/**
 * Keep the mapping, so next month's sheet needs none.
 *
 * Saved against the account rather than the batch: the alias is a fact about
 * what this company calls that account, and it should work for any sheet that
 * uses the same word.
 */
async function rememberAccountAliases(companyId: string, accountMap: Record<string, string>) {
  for (const [category, accountId] of Object.entries(accountMap)) {
    if (!category.trim()) continue;
    const account = await prisma.account.findFirst({
      where: { id: accountId, companyId },
      select: { id: true, name: true, code: true, importAliases: true },
    });
    if (!account) continue;
    // Already matched by its own name or code, so an alias would add nothing.
    if (
      normaliseName(account.name) === normaliseName(category) ||
      normaliseName(account.code) === normaliseName(category)
    ) {
      continue;
    }
    if (account.importAliases.some((alias) => normaliseName(alias) === normaliseName(category))) {
      continue;
    }
    await prisma.account.update({
      where: { id: account.id },
      data: { importAliases: [...account.importAliases, category] },
    });
  }
}

/**
 * The blank template offered on the import screen (SPEC §8.3).
 *
 * Built from the column definitions rather than written out by hand, so the
 * template and the parser cannot disagree about what a header is called. It
 * carries this company's own customers and income accounts on a second tab:
 * the two cells people get wrong are the name and the category, and both are
 * right there to copy.
 */
export async function buildSalesReceiptTemplateWorkbook(options: {
  customers: { name: string }[];
  accounts: { code: string; name: string }[];
}): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = APP_NAME;

  const sheet = workbook.addWorksheet("Sales Receipts");
  sheet.columns = SALES_RECEIPT_IMPORT_COLUMNS.map((column) => ({
    header: column.header,
    key: column.key,
    width: column.key === "description" ? 44 : 18,
  }));
  sheet.getRow(1).font = { bold: true };

  // Two example rows, deliberately different from each other: one walk-in
  // paid for goods, one named customer paid for a service. They are meant to
  // be typed over, so they carry no totals and no formulas.
  const account = options.accounts[0]?.name ?? "Sales";
  sheet.addRow({
    date: "8/4/2026",
    num: "OR-1001",
    customer: options.customers[0]?.name ?? "WALK-IN",
    description: "Two sacks of cement",
    amount: 1200,
    account,
    fileLink: "or-1001.pdf",
  });
  sheet.addRow({
    date: "8/18/2026",
    num: "OR-1002",
    customer: options.customers[1]?.name ?? options.customers[0]?.name ?? "Customer Name",
    description: "Bookkeeping, August",
    amount: 8500,
    account: options.accounts[1]?.name ?? account,
    fileLink: "",
  });

  const reference = workbook.addWorksheet("Reference");
  reference.addRow(["How this sheet is read"]);
  reference.getRow(1).font = { bold: true };
  for (const column of SALES_RECEIPT_IMPORT_COLUMNS) {
    reference.addRow([column.header, column.required ? "required" : "optional", column.note]);
  }
  reference.addRow([]);
  reference.addRow([
    "Each row becomes a sale with its own number and the payment that settled it the same day, so none of them shows as owing.",
  ]);
  reference.addRow([
    "You are asked once, on the review screen, which income account each ACCOUNT word means and which account the money was deposited into.",
  ]);
  reference.addRow([
    "A customer the books have not seen before is created as the import runs. A blank CUSTOMER cell is refused — a sale has to say whose it is.",
  ]);
  reference.addRow([]);
  reference.addRow(["Customers on file"]);
  for (const customer of options.customers) reference.addRow([customer.name]);
  reference.addRow([]);
  reference.addRow(["Income accounts", "Code"]);
  for (const entry of options.accounts) reference.addRow([entry.name, entry.code]);
  reference.getColumn(1).width = 32;
  reference.getColumn(2).width = 14;
  reference.getColumn(3).width = 80;

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Reverse the sheet's headers back into column values for re-validation. */
function rawToValues(raw: Record<string, unknown>) {
  const values: Partial<Record<SalesReceiptColumnKey, unknown>> = {};
  for (const [header, value] of Object.entries(raw)) {
    const column = salesReceiptColumnFor(header);
    if (column && values[column.key] === undefined) values[column.key] = value;
  }
  return values;
}

export { normaliseHeader };
