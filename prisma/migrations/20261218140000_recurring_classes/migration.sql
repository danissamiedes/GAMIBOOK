-- A class on the recurring templates, so what they generate is classified too.
--
-- Per line on the invoice template, which has lines; on the header of the bill
-- template, which does not — it writes one cost on one account.

ALTER TABLE "RecurringInvoiceLine"  ADD COLUMN "classId" TEXT;
ALTER TABLE "RecurringBillTemplate" ADD COLUMN "classId" TEXT;

CREATE INDEX "RecurringInvoiceLine_classId_idx"  ON "RecurringInvoiceLine"("classId");
CREATE INDEX "RecurringBillTemplate_classId_idx" ON "RecurringBillTemplate"("classId");

ALTER TABLE "RecurringInvoiceLine" ADD CONSTRAINT "RecurringInvoiceLine_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RecurringBillTemplate" ADD CONSTRAINT "RecurringBillTemplate_classId_fkey"
    FOREIGN KEY ("classId") REFERENCES "Class"("id") ON DELETE SET NULL ON UPDATE CASCADE;
