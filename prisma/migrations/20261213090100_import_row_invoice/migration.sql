-- Which invoice a committed sales receipt row became.
--
-- The row already points at the work order, expense or purchase order it
-- turned into; a receipt turns into an invoice, so it needs the fourth
-- column. Nullable like its siblings: a row makes one of them, never two.
ALTER TABLE "ImportRow" ADD COLUMN "invoiceId" TEXT;
