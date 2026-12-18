-- A company's Drive, kept apart from its mailbox. Connecting one must not
-- disturb the other: a book sending through SMTP would otherwise have its
-- mailbox password cleared by somebody connecting Drive.
CREATE TABLE "DriveConnection" (
  "id"                     TEXT NOT NULL,
  "companyId"              TEXT NOT NULL,
  "accountEmail"           TEXT NOT NULL,
  "refreshTokenCiphertext" TEXT NOT NULL,
  "encryptedDataKey"       TEXT NOT NULL,
  "scope"                  TEXT NOT NULL DEFAULT '',
  "needsReconnectAt"       TIMESTAMP(3),
  "lastError"              TEXT,
  "connectedByUserId"      TEXT,
  "connectedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"              TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DriveConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DriveConnection_companyId_key" ON "DriveConnection" ("companyId");

ALTER TABLE "DriveConnection" ADD CONSTRAINT "DriveConnection_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The person who connected it is worth keeping, but losing them must not lose
-- the connection: a bookkeeper leaving does not unfile a year of receipts.
ALTER TABLE "DriveConnection" ADD CONSTRAINT "DriveConnection_connectedByUserId_fkey"
  FOREIGN KEY ("connectedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
