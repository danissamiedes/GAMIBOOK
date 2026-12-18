-- Where a receipt sits in the company's Drive folder, once GAMIBOOK has filed
-- it there. All nullable and nothing backfilled: a receipt uploaded before
-- this simply has no link, which is the truth about it.
ALTER TABLE "ReceiptUpload" ADD COLUMN "driveFileId" TEXT;
ALTER TABLE "ReceiptUpload" ADD COLUMN "driveViewUrl" TEXT;
ALTER TABLE "ReceiptUpload" ADD COLUMN "driveFiledAt" TIMESTAMP(3);
ALTER TABLE "ReceiptUpload" ADD COLUMN "driveError" TEXT;

-- No index for the nightly sweep: it filters on companyId and a null
-- driveFileId, and Prisma's schema cannot express a partial index, so adding
-- one here would read as drift at every later migration. The existing
-- (companyId, status, createdAt) index carries the query well enough at the
-- volumes a receipt queue reaches.
