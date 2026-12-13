-- Sales paid on the spot, imported from a spreadsheet (SPEC §8.3).
--
-- Its own batch kind, for the same reason the consultant bill sheet has one:
-- a different document, different columns, reviewed on a different screen
-- under a different section. A batch has to be able to say which it is.
--
-- Alone in its own migration because Postgres will not add a value to an enum
-- and use it in the same transaction.
ALTER TYPE "ImportBatchKind" ADD VALUE 'SALES_RECEIPT';
