-- Whose Google account a company's Drive folder lives in. Null means its own,
-- which is what every existing company gets: nothing is backfilled, and no
-- book starts borrowing another's connection without somebody choosing it.
ALTER TABLE "Company" ADD COLUMN "driveAccountCompanyId" TEXT;

CREATE INDEX "Company_driveAccountCompanyId_idx" ON "Company" ("driveAccountCompanyId");

-- SET NULL rather than CASCADE: deleting the company that held the Google
-- connection must not delete the books that were filing through it. They fall
-- back to their own connection and say so on the row.
ALTER TABLE "Company" ADD CONSTRAINT "Company_driveAccountCompanyId_fkey"
  FOREIGN KEY ("driveAccountCompanyId") REFERENCES "Company"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
