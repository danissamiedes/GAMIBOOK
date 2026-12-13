import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { buildSalesReceiptTemplateWorkbook } from "@/lib/imports/sales-receipts";

/** The downloadable template, carrying this company's own names and codes. */
export async function GET() {
  const scope = await sectionScope("SALES");

  const [customers, accounts, depositAccounts] = await Promise.all([
    prisma.customer.findMany({
      where: { ...scope.where, isActive: true },
      select: { name: true },
      orderBy: { name: "asc" },
    }),
    prisma.account.findMany({
      where: { ...scope.where, isActive: true, type: "INCOME" },
      select: { code: true, name: true },
      orderBy: { code: "asc" },
    }),
    prisma.account.findMany({
      where: {
        ...scope.where,
        isActive: true,
        subtype: { in: ["CASH", "UNDEPOSITED_FUNDS"] },
      },
      select: { code: true, name: true },
      orderBy: { code: "asc" },
    }),
  ]);

  const bytes = await buildSalesReceiptTemplateWorkbook({
    customers,
    accounts,
    depositAccounts,
  });

  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": 'attachment; filename="sales-receipt-import-template.xlsx"',
    },
  });
}
