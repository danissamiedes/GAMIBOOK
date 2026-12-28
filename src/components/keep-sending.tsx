"use client";

import Link from "next/link";
import { useEffect, useRef, useTransition } from "react";
import { Button } from "@/components/ui";

/**
 * A bulk send that finishes itself (SPEC §10.1).
 *
 * A pass stops at 45 seconds so the server cannot cut it off with a message
 * half-uploaded, which left the rest queued behind a button somebody had to
 * keep pressing — eighteen work orders meant standing over the screen. The
 * passes are still 45 seconds; this asks for the next one as soon as the last
 * lands, until the queue is empty.
 *
 * Nothing goes out unwatched: it runs while the page is open, and closing the
 * tab leaves the batch where it stopped, resumable exactly as before.
 *
 * Whether it should be running at all is decided on the server and arrives in
 * `auto`: stopping is a link, and a pass that moved nothing comes back saying
 * so. This holds no state of its own beyond the one guard below, because the
 * page navigates to itself after every pass and anything kept here would have
 * to survive that.
 *
 * The guard: one pass per count, ever. Two passes against one queue would race
 * for the same items, and the loser's work is somebody's second copy.
 */
export function KeepSending({
  auto,
  remaining,
  resume,
  stopHref,
  stalled,
  noun,
}: {
  /** Decided by the page: queued work, not paused, and the last pass moved. */
  auto: boolean;
  remaining: number;
  /** Runs one pass and redirects back here. */
  resume: () => Promise<void>;
  /** Where "Stop" goes — the same page, with the brakes on. */
  stopHref: string;
  /** The last pass sent none of them, so it is waiting rather than looping. */
  stalled: boolean;
  noun: string;
}) {
  const [running, startPass] = useTransition();
  // Keyed on the count rather than on mounting: navigating to the same page
  // can leave this component mounted, so the guard follows the work.
  const askedFor = useRef<number | null>(null);

  useEffect(() => {
    if (!auto || remaining <= 0 || askedFor.current === remaining) return;
    askedFor.current = remaining;
    startPass(() => {
      void resume();
    });
  }, [auto, remaining, resume]);

  if (running) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled>
          Sending… {remaining} left
        </Button>
        {/* Stops after the pass in flight, never during it: a message half
            sent is the thing the budget exists to prevent. */}
        <Link href={stopHref}>
          <Button type="button" variant="secondary">
            Stop after this one
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* A form, so the page still works with no script: then it is the button
          it always was, and pressing it sends the next 45 seconds' worth. */}
      <form action={resume}>
        <Button type="submit">Continue sending — {remaining} left</Button>
      </form>
      {stalled ? (
        <span className="text-xs text-amber-700 dark:text-amber-500">
          That pass sent no {noun}s, so it stopped rather than keep trying. The results below say
          why.
        </span>
      ) : auto ? null : (
        <span className="text-xs text-slate-600 dark:text-slate-400">
          Stopped. Nothing still queued has gone out.
        </span>
      )}
    </div>
  );
}
