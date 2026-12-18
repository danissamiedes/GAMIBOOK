-- Classes: the second dimension on a line, beside the account.
--
-- Nothing is backfilled and nothing becomes required. Every existing line
-- keeps a null class and reads as "Unclassified" on the report; a book that
-- never opens a class is unaffected.

CREATE TABLE "Class" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Class_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Class_companyId_name_key" ON "Class"("companyId", "name");
CREATE INDEX "Class_companyId_isActive_idx" ON "Class"("companyId", "isActive");

ALTER TABLE "Class" ADD CONSTRAINT "Class_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "JournalLine"       ADD COLUMN "classId" TEXT;
ALTER TABLE "InvoiceLine"       ADD COLUMN "classId" TEXT;
ALTER TABLE "ExpenseLine"       ADD COLUMN "classId" TEXT;
ALTER TABLE "SalesOrderLine"    ADD COLUMN "classId" TEXT;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "classId" TEXT;

CREATE INDEX "JournalLine_classId_idx"       ON "JournalLine"("classId");
CREATE INDEX "InvoiceLine_classId_idx"       ON "InvoiceLine"("classId");
CREATE INDEX "ExpenseLine_classId_idx"       ON "ExpenseLine"("classId");
CREATE INDEX "SalesOrderLine_classId_idx"    ON "SalesOrderLine"("classId");
CREATE INDEX "PurchaseOrderLine_classId_idx" ON "PurchaseOrderLine"("classId");

ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ExpenseLine" ADD CONSTRAINT "ExpenseLine_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
