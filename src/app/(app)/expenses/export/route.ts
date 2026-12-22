import { sectionScope } from "@/lib/session-scope";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/lib/audit";
import { buildExpensesWorkbook, expensesFilename } from "@/lib/exports/expenses-workbook";
import { expenseFilters } from "../filters";
import { today } from "@/lib/dates";

/**
 * The direct expenses or bills list, as a spreadsheet.
 *
 * Scoped exactly like the screen it comes from: the VENDORS section, and
 * regular vendors only. A consultant's bill belongs to the Consultants section
 * and must not leave through here — an export is the easiest place to
 * accidentally widen access, because nobody sees the rows go by.
 *
 * It carries the screen's filters, because a spreadsheet that quietly held a
 * year when the list on screen held a month would be believed.
 */
export async function GET(request: Request) {
  const scope = await sectionScope("VENDORS");
  const url = new URL(request.url);
  const params = Object.fromEntries(url.searchParams);

  const company = await prisma.company.findFirstOrThrow({
    where: { id: scope.companyId },
    select: { name: true, fiscalYearStartMonth: true },
  });
  const { kind, where } = expenseFilters(params, scope.where, today(), company.fiscalYearStartMonth);

  const expenses = await prisma.expense.findMany({
    where,
    include: { vendor: { select: { name: true } } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
  });

  const bytes = await buildExpensesWorkbook({
    kind,
    companyName: company.name,
    rows: expenses.map((expense) => ({
      date: expense.date,
      reference: expense.reference,
      vendorName: expense.vendor?.name ?? null,
      description: expense.description,
      amount: expense.amount.toFixed(2),
      balanceDue: expense.balanceDue.toFixed(2),
      currency: expense.currency,
      receiptUrl: expense.receiptUrl,
    })),
  });

  await writeAudit({
    companyId: scope.companyId,
    userId: scope.userId,
    action: kind === "BILL" ? "bills.exported" : "expenses.exported",
    entityType: "Expense",
    summary: `${expenses.length} row${expenses.length === 1 ? "" : "s"}`,
  });

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${expensesFilename(
        kind,
        company.name,
        new Date(),
      )}"`,
      "cache-control": "private, no-store",
    },
  });
}
