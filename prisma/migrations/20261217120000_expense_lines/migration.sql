-- SPEC §8.2: a bill or expense is split across accounts by lines.
-- CreateTable
CREATE TABLE "ExpenseLine" (
    "id" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "ExpenseLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExpenseLine_accountId_idx" ON "ExpenseLine"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseLine_expenseId_lineNumber_key" ON "ExpenseLine"("expenseId", "lineNumber");

-- AddForeignKey
ALTER TABLE "ExpenseLine" ADD CONSTRAINT "ExpenseLine_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every expense recorded before this had exactly one account and one amount.
-- It becomes its single line, so nothing has to read the header's account to
-- know what an expense was coded to.
INSERT INTO "ExpenseLine" ("id", "expenseId", "lineNumber", "description", "amount", "accountId")
SELECT
    'xl_' || "id",
    "id",
    1,
    NULL,
    "amount",
    "expenseAccountId"
FROM "Expense";
