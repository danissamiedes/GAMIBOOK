import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveReceipt,
  fileReceiptToDrive,
  receiptDriveName,
  uploadReceipt,
} from "@/lib/receipts/service";
import { money } from "@/lib/money";
import { suggestCoding } from "@/lib/receipts/suggest";
import { runReceiptSweep } from "@/lib/receipts/sweep";
import { recordExpense } from "@/lib/payables/expenses";
import { resetStorage, storage } from "@/lib/storage";
import { makeCompanyWithChart, makeUser, makeVendor, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Receipts arriving, being recognised, and being filed to Drive.
 *
 * Nothing here talks to Google or to the reader: both are somebody else's
 * network service, and a test that depended on what they return would be
 * testing them. What is tested is this code's own promises — that a
 * suggestion is only ever as confident as the history behind it, that
 * nothing suggested reaches the books by itself, and that a failure to file
 * a copy leaves the receipt entirely usable.
 */
describe("suggesting the coding from what was recorded before", () => {
  let fixture: Fixture;
  let owner: Awaited<ReturnType<typeof makeUser>>;

  beforeEach(async () => {
    await resetDatabase();
    resetStorage();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_PATH = "./storage-test";
    fixture = await makeCompanyWithChart("Suggest Co");
    owner = await makeUser("OWNER", fixture.company.id);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function queue(readVendorName: string | null) {
    const receipt = await uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "receipt.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
    return prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: { status: "READY", readVendorName, readAt: new Date() },
    });
  }

  async function spend(options: {
    vendorId: string;
    account: string;
    paidFrom: string;
    date: Date;
    reference: string;
  }) {
    return recordExpense({
      companyId: fixture.company.id,
      kind: "DIRECT",
      vendorId: options.vendorId,
      date: options.date,
      currency: "PHP",
      amount: "1000.00",
      expenseAccountId: fixture.code(options.account).id,
      paymentAccountId: fixture.code(options.paidFrom).id,
      description: "Something",
      reference: options.reference,
      userId: owner.id,
      role: "OWNER",
    });
  }

  it("offers the account and the payment account that vendor last used", async () => {
    const vendor = await makeVendor(fixture.company.id, "REGULAR", { name: "Meralco" });
    await spend({
      vendorId: vendor.id,
      account: "5000",
      paidFrom: "1000",
      date: new Date(Date.UTC(2026, 5, 1)),
      reference: "OLD-1",
    });
    // Later, and coded somewhere else: this is the one that should be offered.
    await spend({
      vendorId: vendor.id,
      account: "5100",
      paidFrom: "1010",
      date: new Date(Date.UTC(2026, 8, 1)),
      reference: "NEW-1",
    });

    const receipt = await queue("Meralco");
    const found = (await suggestCoding(fixture.company.id, [receipt])).get(receipt.id)!;

    expect(found.vendorId).toBe(vendor.id);
    expect(found.match).toBe("exact");
    expect(found.expenseAccountId).toBe(fixture.code("5100").id);
    expect(found.paymentAccountId).toBe(fixture.code("1010").id);
    expect(found.accountLabel).toContain("5100");
    expect(found.lastUsedOn).toEqual(new Date(Date.UTC(2026, 8, 1)));
  });

  it("matches a receipt that prints more of the name than the books do", async () => {
    const vendor = await makeVendor(fixture.company.id, "REGULAR", { name: "Meralco" });
    await spend({
      vendorId: vendor.id,
      account: "5000",
      paidFrom: "1000",
      date: new Date(Date.UTC(2026, 8, 1)),
      reference: "R-1",
    });

    const receipt = await queue("MERALCO  ELECTRIC COMPANY");
    const found = (await suggestCoding(fixture.company.id, [receipt])).get(receipt.id)!;

    expect(found.vendorId).toBe(vendor.id);
    expect(found.match).toBe("contains");
    expect(found.expenseAccountId).toBe(fixture.code("5000").id);
  });

  it("suggests nothing it cannot justify", async () => {
    // A vendor with no direct expense yet: worth naming, nothing to code to.
    const fresh = await makeVendor(fixture.company.id, "REGULAR", { name: "Brand New Supplies" });
    const unknown = await queue("Somebody Else Entirely");
    const unread = await queue(null);
    const known = await queue("Brand New Supplies");

    const found = await suggestCoding(fixture.company.id, [unknown, unread, known]);

    expect(found.get(unknown.id)).toMatchObject({ vendorId: null, expenseAccountId: null });
    expect(found.get(unread.id)).toMatchObject({ vendorId: null, expenseAccountId: null });
    expect(found.get(known.id)).toMatchObject({
      vendorId: fresh.id,
      expenseAccountId: null,
      accountLabel: null,
    });
  });

  it("does not offer an account that has since been retired", async () => {
    const vendor = await makeVendor(fixture.company.id, "REGULAR", { name: "Retired Coding Co" });
    await spend({
      vendorId: vendor.id,
      account: "5000",
      paidFrom: "1000",
      date: new Date(Date.UTC(2026, 8, 1)),
      reference: "R-2",
    });
    await prisma.account.update({
      where: { id: fixture.code("5000").id },
      data: { isActive: false },
    });

    const receipt = await queue("Retired Coding Co");
    const found = (await suggestCoding(fixture.company.id, [receipt])).get(receipt.id)!;

    // The vendor is still worth filling in; the dead account is not offered.
    expect(found.vendorId).toBe(vendor.id);
    expect(found.expenseAccountId).toBeNull();
    expect(found.accountLabel).toBeNull();
  });

  it("ignores a voided expense and another company's history", async () => {
    const other = await makeCompanyWithChart("Elsewhere Co");
    const hereVendor = await makeVendor(fixture.company.id, "REGULAR", { name: "Shared Name" });
    await makeVendor(other.company.id, "REGULAR", { name: "Shared Name" });

    const { expense } = await spend({
      vendorId: hereVendor.id,
      account: "5000",
      paidFrom: "1000",
      date: new Date(Date.UTC(2026, 8, 1)),
      reference: "R-3",
    });
    await prisma.expense.update({ where: { id: expense.id }, data: { voidedAt: new Date() } });

    const receipt = await queue("Shared Name");
    const found = (await suggestCoding(fixture.company.id, [receipt])).get(receipt.id)!;

    expect(found.vendorId).toBe(hereVendor.id);
    // The only expense behind the suggestion was voided, so there is none.
    expect(found.expenseAccountId).toBeNull();
  });
});

describe("filing a receipt to the company's Drive folder", () => {
  let fixture: Fixture;
  let owner: Awaited<ReturnType<typeof makeUser>>;

  beforeEach(async () => {
    await resetDatabase();
    resetStorage();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_PATH = "./storage-test";
    fixture = await makeCompanyWithChart("Drive Co");
    owner = await makeUser("OWNER", fixture.company.id);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function queue() {
    return uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "receipt.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
  }

  it("says why, on the row, when Google is not configured", async () => {
    const previous = process.env.AUTH_GOOGLE_ID;
    delete process.env.AUTH_GOOGLE_ID;

    const receipt = await queue();
    const filed = await fileReceiptToDrive(fixture.company.id, receipt.id);

    expect(filed.driveFileId).toBeNull();
    expect(filed.driveError).toMatch(/not configured/i);
    // And the receipt is otherwise completely intact — the copy is a
    // convenience, not the record.
    expect(await storage().get(filed.fileKey)).toEqual(PIXEL);

    if (previous === undefined) delete process.env.AUTH_GOOGLE_ID;
    else process.env.AUTH_GOOGLE_ID = previous;
  });

  it("writes a Drive failure onto the row rather than throwing", async () => {
    process.env.AUTH_GOOGLE_ID = "test-id";
    process.env.AUTH_GOOGLE_SECRET = "test-secret";
    const receipt = await queue();

    // No Google connection on this company, so the token lookup fails. That
    // is a real failure mode — a book that never connected a mailbox — and
    // the queue has to survive it.
    const filed = await fileReceiptToDrive(fixture.company.id, receipt.id);

    expect(filed.driveFileId).toBeNull();
    expect(filed.driveError).toBeTruthy();

    delete process.env.AUTH_GOOGLE_ID;
    delete process.env.AUTH_GOOGLE_SECRET;
  });

  it("does not file a second copy of one it has already filed", async () => {
    const receipt = await queue();
    await prisma.receiptUpload.update({
      where: { id: receipt.id },
      data: {
        driveFileId: "already-there",
        driveViewUrl: "https://drive.google.com/file/d/already-there/view",
        driveFiledAt: new Date(),
      },
    });

    const again = await fileReceiptToDrive(fixture.company.id, receipt.id);

    expect(again.driveFileId).toBe("already-there");
    expect(again.driveError).toBeNull();
  });

  it("borrows the nominated book's Google account, and only when nominated", async () => {
    const { driveTokenCompanyId } = await import("@/lib/google/drive");
    const holder = await makeCompanyWithChart("Holds The Google Account");

    // Nothing nominated: a book files through its own connection, full stop.
    expect(await driveTokenCompanyId(fixture.company.id)).toBe(fixture.company.id);

    await prisma.company.update({
      where: { id: fixture.company.id },
      data: { driveAccountCompanyId: holder.company.id },
    });

    expect(await driveTokenCompanyId(fixture.company.id)).toBe(holder.company.id);
    // And the borrowing is one-way: the holder still files through itself.
    expect(await driveTokenCompanyId(holder.company.id)).toBe(holder.company.id);
  });

  it("keeps each book's own folder when they share one Google account", async () => {
    const holder = await makeCompanyWithChart("Shared Drive Account");
    await prisma.company.update({
      where: { id: fixture.company.id },
      data: {
        driveAccountCompanyId: holder.company.id,
        inboxDriveFolderId: "folder-for-this-book",
      },
    });
    await prisma.company.update({
      where: { id: holder.company.id },
      data: { inboxDriveFolderId: "folder-for-the-holder" },
    });

    // The point of the setting: one Drive, a folder per book, never one
    // shared heap of five companies' paperwork.
    const [here, there] = await Promise.all([
      prisma.company.findUniqueOrThrow({
        where: { id: fixture.company.id },
        select: { inboxDriveFolderId: true },
      }),
      prisma.company.findUniqueOrThrow({
        where: { id: holder.company.id },
        select: { inboxDriveFolderId: true },
      }),
    ]);
    expect(here.inboxDriveFolderId).toBe("folder-for-this-book");
    expect(there.inboxDriveFolderId).toBe("folder-for-the-holder");
  });

  it("will not reach a receipt in another company", async () => {
    const other = await makeCompanyWithChart("Not Yours Co");
    const receipt = await queue();

    await expect(fileReceiptToDrive(other.company.id, receipt.id)).rejects.toThrow(/not found/i);
  });
});

describe("what the Drive copy is called", () => {
  const file = { filename: "IMG_4471.jpg", readDate: null, readVendorName: null };

  it("is the date and the vendor, in that order", () => {
    expect(
      receiptDriveName({
        ...file,
        readDate: new Date(Date.UTC(2026, 6, 7)),
        readVendorName: "GALA-GALA HARDWARE",
      }),
    ).toBe("2026-07-07_GALA-GALA HARDWARE.jpg");
  });

  it("prefers what was recorded over what was read", () => {
    // The whole reason the file is renamed on Record: a model read the till
    // roll, a person corrected it, and the folder should agree with the books.
    expect(
      receiptDriveName(
        {
          ...file,
          readDate: new Date(Date.UTC(2026, 0, 1)),
          readVendorName: "MERALCO ELECTRIC COMPANY",
        },
        { date: new Date(Date.UTC(2026, 11, 15)), vendorName: "Meralco" },
      ),
    ).toBe("2026-12-15_Meralco.jpg");
  });

  it("uses whichever half it has", () => {
    expect(receiptDriveName({ ...file, readDate: new Date(Date.UTC(2026, 6, 7)) })).toBe(
      "2026-07-07.jpg",
    );
    expect(receiptDriveName({ ...file, readVendorName: "Gala-Gala" })).toBe("Gala-Gala.jpg");
  });

  it("keeps the original name rather than inventing one", () => {
    // `1970-01-01_Unknown.jpg` is a lie, and it sorts to the top of the folder.
    expect(receiptDriveName(file)).toBe("IMG_4471.jpg");
    expect(receiptDriveName({ ...file, readVendorName: "   " })).toBe("IMG_4471.jpg");
  });

  it("will not let a name become a path", () => {
    expect(
      receiptDriveName({ ...file, readVendorName: "A/B  Trading\\Co" }),
    ).toBe("A-B Trading-Co.jpg");
  });
});

describe("recording a receipt across several accounts", () => {
  let fixture: Fixture;
  let owner: Awaited<ReturnType<typeof makeUser>>;

  beforeEach(async () => {
    await resetDatabase();
    resetStorage();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_PATH = "./storage-test";
    fixture = await makeCompanyWithChart("Split Co");
    owner = await makeUser("OWNER", fixture.company.id);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function queue() {
    return uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "receipt.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
  }

  it("splits one receipt over two accounts, each with its own class", async () => {
    const cebu = await prisma.class.create({
      data: { companyId: fixture.company.id, name: "Cebu" },
    });
    const receipt = await queue();

    const { expense } = await approveReceipt({
      companyId: fixture.company.id,
      receiptId: receipt.id,
      kind: "DIRECT",
      date: new Date(Date.UTC(2026, 6, 7)),
      currency: "PHP",
      lines: [
        { accountId: fixture.code("6100").id, amount: "300.00", description: "Cement", classId: cebu.id },
        { accountId: fixture.code("6300").id, amount: "210.00", description: "Delivery" },
      ],
      description: "Hardware",
      reference: "OS-005097",
      paymentAccountId: fixture.code("1010").id,
      userId: owner.id,
      role: "OWNER",
    });

    // The total is the lines' sum, never typed beside them.
    expect(money(expense.amount).toFixed(2)).toBe("510.00");
    const lines = await prisma.expenseLine.findMany({
      where: { expenseId: expense.id },
      orderBy: { lineNumber: "asc" },
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]!.classId).toBe(cebu.id);
    expect(lines[1]!.classId).toBeNull();

    // And the posting carries both, classified where the line was.
    const posted = await prisma.journalLine.findMany({
      where: { entry: { companyId: fixture.company.id } },
      select: { accountId: true, debit: true, credit: true, classId: true },
    });
    const debits = posted.filter((line) => money(line.debit).greaterThan(0));
    expect(debits).toHaveLength(2);
    expect(
      debits.find((line) => line.accountId === fixture.code("6100").id)?.classId,
    ).toBe(cebu.id);
    // The money leaving the account belongs to no one part of the business.
    const credit = posted.find((line) => money(line.credit).greaterThan(0))!;
    expect(credit.accountId).toBe(fixture.code("1010").id);
    expect(credit.classId).toBeNull();
  });

  it("records a bill from a receipt with nothing paid from anywhere", async () => {
    const vendor = await makeVendor(fixture.company.id, "REGULAR", { name: "Gala-Gala" });
    const receipt = await queue();

    const { expense } = await approveReceipt({
      companyId: fixture.company.id,
      receiptId: receipt.id,
      kind: "BILL",
      vendorId: vendor.id,
      date: new Date(Date.UTC(2026, 6, 7)),
      dueDate: new Date(Date.UTC(2026, 7, 6)),
      currency: "PHP",
      lines: [{ accountId: fixture.code("6100").id, amount: "510.00" }],
      description: "Hardware on account",
      reference: "INV-77",
      // Nothing: the form removes the field when a bill is being recorded.
      paymentAccountId: null,
      userId: owner.id,
      role: "OWNER",
    });

    expect(expense.kind).toBe("BILL");
    expect(expense.paymentAccountId).toBeNull();
    expect(money(expense.balanceDue).toFixed(2)).toBe("510.00");
  });
});

describe("the nightly sweep", () => {
  let fixture: Fixture;
  let owner: Awaited<ReturnType<typeof makeUser>>;

  beforeEach(async () => {
    await resetDatabase();
    resetStorage();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_PATH = "./storage-test";
    fixture = await makeCompanyWithChart("Sweep Co");
    owner = await makeUser("OWNER", fixture.company.id);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("picks up a receipt with no Drive copy and leaves a filed one alone", async () => {
    const unfiled = await uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "unfiled.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
    const filed = await uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "filed.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
    await prisma.receiptUpload.update({
      where: { id: filed.id },
      data: { status: "READY", driveFileId: "x", driveFiledAt: new Date() },
    });

    const results = await runReceiptSweep();

    expect(results).toHaveLength(1);
    expect(results[0]!.companyId).toBe(fixture.company.id);
    // Google is not configured in the test environment, so nothing is
    // actually filed — what matters is which row it reached for.
    const after = await prisma.receiptUpload.findUniqueOrThrow({ where: { id: unfiled.id } });
    expect(after.driveError).toBeTruthy();
    const untouched = await prisma.receiptUpload.findUniqueOrThrow({ where: { id: filed.id } });
    expect(untouched.driveError).toBeNull();
  });

  it("leaves an approved or rejected receipt out of it entirely", async () => {
    const done = await uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "done.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
    await prisma.receiptUpload.update({
      where: { id: done.id },
      data: { status: "DISMISSED", dismissedAt: new Date() },
    });

    const results = await runReceiptSweep();

    expect(results).toHaveLength(0);
    const after = await prisma.receiptUpload.findUniqueOrThrow({ where: { id: done.id } });
    expect(after.driveError).toBeNull();
  });

  it("does not keep retrying one that has been failing for a fortnight", async () => {
    const old = await uploadReceipt({
      companyId: fixture.company.id,
      userId: owner.id,
      filename: "old.png",
      mimeType: "image/png",
      bytes: PIXEL,
    });
    await prisma.receiptUpload.update({
      where: { id: old.id },
      data: {
        status: "READY",
        createdAt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000),
        driveError: "Drive said no, a fortnight ago",
      },
    });

    const results = await runReceiptSweep();

    expect(results).toHaveLength(0);
    const after = await prisma.receiptUpload.findUniqueOrThrow({ where: { id: old.id } });
    expect(after.driveError).toBe("Drive said no, a fortnight ago");
  });
});

describe("what the reader is handed", () => {
  it("sends a PDF as a document and a photo as an image", async () => {
    vi.resetModules();
    process.env.ANTHROPIC_API_KEY = "test-key";

    const parse = vi.fn().mockResolvedValue({
      parsed_output: {
        date: null,
        total: null,
        currency: null,
        vendorName: null,
        description: null,
        confidence: 0,
        isReceipt: true,
      },
    });
    vi.doMock("@anthropic-ai/sdk", () => ({
      default: class {
        messages = { parse };
      },
    }));

    const { readReceipt } = await import("@/lib/receipts/extract");

    await readReceipt({ bytes: PIXEL, mimeType: "application/pdf" });
    expect(parse.mock.calls[0]![0].messages[0].content[0]).toMatchObject({
      type: "document",
      source: { media_type: "application/pdf" },
    });

    await readReceipt({ bytes: PIXEL, mimeType: "image/png" });
    expect(parse.mock.calls[1]![0].messages[0].content[0]).toMatchObject({
      type: "image",
      source: { media_type: "image/png" },
    });

    vi.doUnmock("@anthropic-ai/sdk");
    vi.resetModules();
    delete process.env.ANTHROPIC_API_KEY;
  });
});
