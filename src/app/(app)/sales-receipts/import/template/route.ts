import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { buildSalesReceiptTemplateWorkbook } from "@/lib/imports/sales-receipts";
import { codingAccounts } from "@/lib/ledger/coding-accounts";

/** The downloadable template, carrying this company's own names and codes. */
export async function GET() {
  const scope = await sectionScope("SALES");

  const [customers, accounts, depositAccounts] = await Promise.all([
    prisma.customer.findMany({
      where: { ...scope.where, isActive: true },
      select: { name: true },
      orderBy: { name: "asc" },
    }),
    // The whole chart bar the control accounts, which is what the form
    // offers and what the import now accepts. A template that listed income
    // accounts only would be telling people a receipt cannot take a deposit.
    codingAccounts(scope.companyId, "SALE").then((groups) =>
      groups.flatMap((group) => group.accounts.map(({ code, name }) => ({ code, name }))),
    ),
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
