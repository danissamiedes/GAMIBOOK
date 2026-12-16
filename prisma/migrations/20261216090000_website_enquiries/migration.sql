-- CreateEnum
CREATE TYPE "EnquiryStatus" AS ENUM ('NEW', 'CONTACTED', 'CLOSED');

-- CreateTable
CREATE TABLE "WebsiteEnquiry" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "business" TEXT,
    "plan" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "message" TEXT,
    "status" "EnquiryStatus" NOT NULL DEFAULT 'NEW',
    "handledAt" TIMESTAMP(3),
    "handledByUserId" TEXT,
    "notes" TEXT,
    "notifiedEmailLogId" TEXT,
    "acknowledgedEmailLogId" TEXT,
    "mailProblem" TEXT,
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebsiteEnquiry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebsiteEnquiry_status_createdAt_idx" ON "WebsiteEnquiry"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WebsiteEnquiry_createdAt_idx" ON "WebsiteEnquiry"("createdAt");

