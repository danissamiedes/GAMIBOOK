-- Every company needs every document sequence it can be asked for.
--
-- Purchase orders shipped with their sequence added to the defaults a NEW
-- company is created with, and nothing was done for the companies that already
-- existed. Issuing a purchase order allocates its number, so on every book
-- older than the feature that allocation threw "No PURCHASE_ORDER sequence
-- configured for this company" and the order stayed a draft — a screen that
-- could not do the one thing it is for.
--
-- Sales orders had the same gap, fixed at the time by a loose SQL file run by
-- hand (prisma/backfill-sales-order-sequence.sql). A file somebody has to
-- remember to run is not a fix, so it is repeated here: this is idempotent,
-- and a company that already has the row keeps its own numbering.
INSERT INTO "NumberSequence" ("id", "companyId", "kind", "prefix", "nextValue")
SELECT gen_random_uuid()::text, c."id", k.kind::"SequenceKind", k.prefix, k.next
FROM "Company" c
CROSS JOIN (VALUES
  ('PURCHASE_ORDER', 'PO', 1001),
  ('SALES_ORDER', 'SO', 1001),
  ('WORK_ORDER', 'WO', 1001),
  ('INVOICE', 'INV', 1001),
  ('JOURNAL_ENTRY', 'JE', 1)
) AS k(kind, prefix, next)
WHERE NOT EXISTS (
  SELECT 1 FROM "NumberSequence" s
  WHERE s."companyId" = c."id" AND s."kind" = k.kind::"SequenceKind"
);
