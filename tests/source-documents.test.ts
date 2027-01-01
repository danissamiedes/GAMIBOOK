import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { recordExpense } from "@/lib/payables/expenses";
import { issueInvoice } from "@/lib/invoices/service";
import { accountDetail } from "@/lib/reports/general-ledger";
import { transactionDetail } from "@/lib/reports/transaction-detail";
import { sourceDocumentHref } from "@/lib/reports/source-documents";
import { postJournalEntry } from "@/lib/ledger/post";
import {
  makeCompanyWithChart,
  makeCustomer,
  makeDraftInvoice,
  makeUser,
  makeVendor,
  prisma,
  resetDatabase,
} from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

const at = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day));

/**
 * Drilling the last step: from a posted line to the document that caused it
 * (SPEC §12).
 *
 * A figure on a report is only useful if it can be followed all the way to
 * the bill somebody can correct. The reference is half of that — "expense" on
 * twelve rows says nothing, while the supplier's own number says which piece
 * of paper to find.
 */
describe("a line's source document", () => {
  let fixture: Fixture;
  let owner: Awaited<ReturnType<typeof makeUser>>;

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Drill Co", "PHP");
    owner = await makeUser("OWNER", fixture.company.id);
  });

  it("sends each kind of document to its own page", () => {
    expect(sourceDocumentHref("EXPENSE", "abc")).toBe("/expenses/abc");
    expect(sourceDocumentHref("INVOICE", "abc")).toBe("/invoices/abc");
    expect(sourceDocumentHref("WORK_ORDER", "abc")).toBe("/work-orders/abc");
    expect(sourceDocumentHref("VENDOR_CREDIT", "abc")).toBe("/vendor-credits/abc");
    expect(sourceDocumentHref("INVOICE_PAYMENT", "abc")).toBe("/payments/abc");
    expect(sourceDocumentHref("CONSULTANT_PAYMENT", "abc")).toBe("/bill-payments/abc");
    // A manual entry is its own document; the line already links to it.
    expect(sourceDocumentHref("MANUAL", "abc")).toBeNull();
    expect(sourceDocumentHref("EXPENSE", null)).toBeNull();
  });

  it("gives a drilled expense line its reference and a link to the expense", async () => {
    const supplier = await makeVendor(fixture.company.id, "REGULAR", { name: "GAISANO" });
    const { expense } = await recordExpense({
      companyId: fixture.company.id,
      kind: "BILL",
      vendorId: supplier.id,
      date: at(2026, 4, 3),
      dueDate: at(2026, 5, 3),
      currency: "PHP",
      amount: "2500.00",
      expenseAccountId: fixture.code("5000").id,
      description: "Supplies",
      reference: "SI-99214",
      userId: owner.id,
      role: "OWNER",
    });

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("5000").id],
      from: at(2026, 1, 1),
      to: at(2026, 12, 31),
    });
    const [row] = detail.groups[0].rows;
    expect(row.reference).toBe("SI-99214");
    expect(row.href).toBe(`/expenses/${expense.id}`);
  });

  it("gives the account ledger the same reference and link", async () => {
    const customer = await makeCustomer(fixture.company.id, { name: "Cebu Retail" });
    const draft = await makeDraftInvoice({
      companyId: fixture.company.id,
      customerId: customer.id,
      currency: "PHP",
      issueDate: at(2026, 4, 3),
      lines: [
        { description: "Design", quantity: "1", rate: "8000", incomeAccountId: fixture.code("4000").id },
      ],
    });
    const issued = await issueInvoice({
      companyId: fixture.company.id,
      invoiceId: draft.id,
      userId: owner.id,
      role: "OWNER",
    });

    const detail = await accountDetail({
      companyId: fixture.company.id,
      accountId: fixture.code("4000").id,
      from: at(2026, 1, 1),
      to: at(2026, 12, 31),
    });
    const [row] = detail.rows;
    expect(row.reference).toBe(issued.invoice.invoiceNumber);
    expect(row.href).toBe(`/invoices/${draft.id}`);
  });

  it("leaves a manual entry without a reference, since the entry is the document", async () => {
    await postJournalEntry({
      companyId: fixture.company.id,
      date: at(2026, 4, 3),
      memo: "Year-end adjustment",
      sourceType: "MANUAL",
      userId: owner.id,
      role: "OWNER",
      lines: [
        { accountId: fixture.code("5000").id, debit: "100.00", credit: "0" },
        { accountId: fixture.code("1000").id, debit: "0", credit: "100.00" },
      ],
    });

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("5000").id],
      from: at(2026, 1, 1),
      to: at(2026, 12, 31),
    });
    const [row] = detail.groups[0].rows;
    expect(row.reference).toBeNull();
    expect(row.href).toBeNull();
    // The entry itself is still reachable, which is what the Entry column does.
    expect(row.entryId).toBeTruthy();
  });

  it("never reaches another company's document", async () => {
    const other = await makeCompanyWithChart("Somebody Else", "PHP");
    const theirVendor = await makeVendor(other.company.id, "REGULAR", { name: "NOT OURS" });
    const theirOwner = await makeUser("OWNER", other.company.id);
    const { expense } = await recordExpense({
      companyId: other.company.id,
      kind: "BILL",
      vendorId: theirVendor.id,
      date: at(2026, 4, 3),
      dueDate: at(2026, 5, 3),
      currency: "PHP",
      amount: "100.00",
      expenseAccountId: other.code("5000").id,
      description: "Theirs",
      reference: "THEIRS-1",
      userId: theirOwner.id,
      role: "OWNER",
    });

    // A line of ours pointing at their id — the shape a crafted URL or a bad
    // migration would leave behind. The lookup is scoped, so no reference of
    // theirs can be printed on our report.
    await postJournalEntry({
      companyId: fixture.company.id,
      date: at(2026, 4, 4),
      memo: "Mislabelled",
      sourceType: "EXPENSE",
      sourceId: expense.id,
      userId: owner.id,
      role: "OWNER",
      lines: [
        { accountId: fixture.code("5000").id, debit: "100.00", credit: "0" },
        { accountId: fixture.code("1000").id, debit: "0", credit: "100.00" },
      ],
    });

    const detail = await transactionDetail({
      companyId: fixture.company.id,
      accountIds: [fixture.code("5000").id],
      from: at(2026, 1, 1),
      to: at(2026, 12, 31),
    });
    const [row] = detail.groups[0].rows;
    expect(row.reference).toBeNull();
  });
});
