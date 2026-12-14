-- CreateEnum
CREATE TYPE "ScheduledReportKind" AS ENUM ('PROFIT_LOSS', 'BALANCE_SHEET', 'AR_AGING', 'AP_AGING');

-- CreateEnum
CREATE TYPE "ReportScheduleRunStatus" AS ENUM ('SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "ReportSchedule" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reports" "ScheduledReportKind"[],
    "periodKey" TEXT NOT NULL DEFAULT 'lastMonth',
    "customFrom" DATE,
    "customTo" DATE,
    "frequency" "RecurringFrequency" NOT NULL,
    "dayOfMonth" INTEGER,
    "dayOfWeek" INTEGER,
    "monthOfYear" INTEGER,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "nextRunDate" DATE NOT NULL,
    "lastRunDate" DATE,
    "toAddresses" TEXT[],
    "ccAddresses" TEXT[],
    "subject" TEXT,
    "message" TEXT,
    "isPaused" BOOLEAN NOT NULL DEFAULT false,
    "createdByUserId" TEXT,

    CONSTRAINT "ReportSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportScheduleRun" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "scheduledDate" DATE NOT NULL,
    "status" "ReportScheduleRunStatus" NOT NULL,
    "emailLogId" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportScheduleRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReportSchedule_companyId_idx" ON "ReportSchedule"("companyId");

-- CreateIndex
CREATE INDEX "ReportSchedule_nextRunDate_idx" ON "ReportSchedule"("nextRunDate");

-- CreateIndex
CREATE INDEX "ReportScheduleRun_scheduleId_createdAt_idx" ON "ReportScheduleRun"("scheduleId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReportScheduleRun_scheduleId_scheduledDate_key" ON "ReportScheduleRun"("scheduleId", "scheduledDate");

-- AddForeignKey
ALTER TABLE "ReportSchedule" ADD CONSTRAINT "ReportSchedule_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportScheduleRun" ADD CONSTRAINT "ReportScheduleRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReportSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

