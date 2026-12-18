-- A sale paid on the spot is posted as an invoice and its payment (SPEC §8.3).
-- Nothing on the invoice said which ones those were, so the receipts could not
-- be listed without guessing at the terms text.
ALTER TABLE "Invoice" ADD COLUMN "isSalesReceipt" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "Invoice_companyId_isSalesReceipt_issueDate_idx"
  ON "Invoice"("companyId", "isSalesReceipt", "issueDate");

-- The receipts already in the books. One code path has ever written these
-- terms — `recordSalesReceipt`, which both the form and the importer go
-- through — so the text is a safe backfill even though it is not a safe
-- long-term test.
UPDATE "Invoice" SET "isSalesReceipt" = true WHERE "terms" = 'Paid on receipt';
