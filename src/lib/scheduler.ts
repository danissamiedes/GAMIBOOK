import { autoCloseStaleEntries } from "@/lib/time/clock";
import { runRecurringInvoices } from "@/lib/invoices/recurring";
import { runRecurringBills } from "@/lib/payables/recurring-bills";
import { runBankAutoLink } from "@/lib/bank/auto-link";
import { runInboxPoll } from "@/lib/receipts/inbox";
import { runReceiptSweep } from "@/lib/receipts/sweep";
import { pruneRateLimits } from "@/lib/rate-limit";
import { expireStaleHolds } from "@/lib/bookings/expire";
import { runReportSchedules } from "@/lib/reports/schedules";

/**
 * In-process scheduler (SPEC §7.2, §8.2a, §9, §12): the stale-shift
 * auto-close, the two recurring runs, the bank auto-link and the scheduled
 * report emails.
 *
 * **No job here sends a document to anyone outside the company.** A work order
 * or an invoice reaches a consultant or a customer only because a person
 * pressed a button for it. That rule is the whole reason the drain job and the
 * reminder job were taken back out: a scheduled sender turned a batch nobody
 * had finished into a second copy of mail that had already gone.
 *
 * `report-schedules` is the one job that sends mail at all, and it sends
 * reports — never a document. The distinction is the point. A document is a
 * demand: it says what somebody owes and starts a clock. A report is a
 * statement of what the books already say, addressed to people a person typed
 * in by hand and can read back on the schedule screen. Nothing it mails
 * creates an obligation, and nothing it mails can be a second copy of a
 * document somebody already received.
 *
 * The recurring runs record documents; they do not send them. The auto-link
 * touches nothing outside the ledger.
 *
 * The jobs themselves are plain functions that take no scheduler state, so
 * moving this to a queue later means replacing this file and nothing else.
 * Nothing schedules itself on import: a server that runs several instances
 * would otherwise run every job several times.
 */

export type Job = {
  name: string;
  /** Minutes between runs. */
  everyMinutes: number;
  run: () => Promise<unknown>;
};

export const JOBS: Job[] = [
  {
    name: "auto-close-stale-shifts",
    everyMinutes: 15,
    run: () => autoCloseStaleEntries(),
  },
  {
    // Hourly rather than daily, because "06:00" is 06:00 in each company's own
    // operating zone and those do not share an hour. The job itself decides
    // whether a company is due, and generating twice is a no-op (SPEC §7.2).
    name: "recurring-invoices",
    everyMinutes: 60,
    run: () => runRecurringInvoices(),
  },
  {
    // Same reasoning as the invoice run above, and separate from it on purpose:
    // a failure recording one company's rent must not stop anyone's invoices
    // going out, and the cron route reports each job's outcome by name.
    name: "recurring-bills",
    everyMinutes: 60,
    run: () => runRecurringBills(),
  },
  {
    // Bills forwarded to a book's own address (SPEC §8.2 extension). Hourly
    // because mail is not urgent and a mailbox read on a timer is a mailbox
    // read: the less often, the better. Nothing posts, so a late pass only
    // means a bill waits an hour longer to be looked at.
    name: "receipt-inbox-poll",
    everyMinutes: 60,
    run: () => runInboxPoll(),
  },
  {
    // The net under the receipt queue: files whose reading or whose copy to
    // Drive did not happen when they were uploaded. Hourly, not nightly —
    // nothing waits on it, so trying again sooner is simply better, and a
    // pass with nothing to do is one indexed query.
    name: "receipt-sweep",
    everyMinutes: 60,
    run: () => runReceiptSweep(),
  },
  {
    // Only the LINK outcome, only where exactly one payment can be meant.
    // Posts nothing and unmatches cleanly, which is why it is allowed to run
    // unattended at all. Off until a company switches it on.
    name: "bank-auto-link",
    everyMinutes: 60,
    run: () => runBankAutoLink(),
  },
  {
    // Writes down what the booking pages already assume: a hold past its minute
    // is not a reservation. Readers do not depend on this having run — the grid
    // and the booker's page work it out themselves — so a host with no cron
    // still behaves correctly, it just leaves tidier lists when it does run.
    name: "expire-stale-holds",
    everyMinutes: 5,
    run: () => expireStaleHolds(),
  },
  {
    // Reports by email (SPEC §12). Hourly for the same reason as the recurring
    // runs: "06:00" is 06:00 in each company's own operating zone. The unique
    // row per (schedule, date) is what makes a second pass harmless, and a
    // schedule that missed several dates sends the latest one only.
    name: "report-schedules",
    everyMinutes: 60,
    run: () => runReportSchedules(),
  },
  {
    // Housekeeping. Nothing depends on it — an expired window is ignored
    // whether or not its row is still there.
    name: "prune-rate-limits",
    everyMinutes: 60 * 24,
    run: () => pruneRateLimits(),
  },
];

const timers = new Map<string, NodeJS.Timeout>();

export function startScheduler(): void {
  if (process.env.SCHEDULER_ENABLED !== "true") return;
  for (const job of JOBS) {
    if (timers.has(job.name)) continue;
    const timer = setInterval(
      () => {
        void job.run().catch((error) => {
          console.error(`[scheduler] ${job.name} failed`, error);
        });
      },
      job.everyMinutes * 60_000,
    );
    timer.unref?.();
    timers.set(job.name, timer);
  }
}

export function stopScheduler(): void {
  for (const [name, timer] of timers) {
    clearInterval(timer);
    timers.delete(name);
  }
}

/** Run one job now, by name — used by the admin screen and by tests. */
export async function runJobNow(name: string) {
  const job = JOBS.find((candidate) => candidate.name === name);
  if (!job) throw new Error(`Unknown job: ${name}`);
  return job.run();
}
