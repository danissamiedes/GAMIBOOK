"use client";

import { useActionState } from "react";
import { sendEnquiry, type EnquiryState } from "./actions";
import { CONTACT_EMAIL, PLAN_OPTIONS, PLATFORM_ADDON_PRICE } from "./content";

/**
 * The consultation enquiry form.
 *
 * It posts. It used to open the visitor's mail client with the message
 * composed, which cost nothing to build and cost leads to run: it needs a mail
 * client configured, it dumps the visitor into a half-written email, and the
 * enquiry only existed if they pressed send in there. People closed the tab.
 *
 * The submission is saved before any mail is attempted, so a lead cannot be
 * lost to a mail problem at either end — see `lib/marketing/enquiries.ts`. The
 * address below stays on the page regardless, because somebody who would
 * rather write their own email should not have to hunt for where to send it.
 */
const INITIAL: EnquiryState = { status: "idle" };

export function ContactForm() {
  const [state, formAction, pending] = useActionState(sendEnquiry, INITIAL);

  const field =
    "w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white";
  const label = "mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300";

  const problem = state.status === "error" ? state.problem : null;
  const fieldError = (name: string) =>
    problem && problem.field === name ? (
      <span className="mt-1.5 block text-xs font-medium text-red-600 dark:text-red-400">
        {problem.message}
      </span>
    ) : null;

  if (state.status === "sent") {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-lg shadow-slate-200/50 dark:border-slate-800 dark:bg-slate-900 dark:shadow-none">
        <div
          className="flex h-full flex-col items-center justify-center py-10 text-center"
          role="status"
        >
          <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-brand-50 dark:bg-brand-600/10">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="size-6 text-brand-600"
            >
              <path
                d="m5 13 4 4L19 7"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
            Thanks — we&rsquo;ve got it.
          </h3>
          <p className="mt-2 max-w-sm text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Your message is with us and a person will reply within one business
            day to set up your free consultation.
            {state.acknowledged ? " A copy is on its way to your inbox." : ""}
          </p>
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
            Need us sooner? Write to{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-brand-600 underline">
              {CONTACT_EMAIL}
            </a>
            .
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-lg shadow-slate-200/50 dark:border-slate-800 dark:bg-slate-900 dark:shadow-none">
      <form action={formAction} className="space-y-5">
        <fieldset disabled={pending} className="space-y-5">
          <label className="block">
            <span className={label}>Full name</span>
            <input name="name" required placeholder="Jane Doe" className={field} />
            {fieldError("name")}
          </label>

          <label className="block">
            <span className={label}>Email</span>
            <input
              name="email"
              type="email"
              required
              placeholder="jane@yourbusiness.com"
              className={field}
            />
            {fieldError("email")}
          </label>

          <label className="block">
            <span className={label}>Business name</span>
            <input name="business" placeholder="Acme LLC" className={field} />
            {fieldError("business")}
          </label>

          <label className="block">
            <span className={label}>Plan you&rsquo;re interested in</span>
            <select name="plan" defaultValue={PLAN_OPTIONS[1]} className={field}>
              {PLAN_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
              <option value="Not sure yet">Not sure yet</option>
            </select>
          </label>

          <label className="block">
            <span className={label}>Which system should your books live in?</span>
            <select name="system" defaultValue="Not sure yet" className={field}>
              <option>The GAMIBOOK system (+{PLATFORM_ADDON_PRICE}/month)</option>
              <option>My own QuickBooks</option>
              <option>My own Xero, FreshBooks or Wave</option>
              <option>Not sure yet</option>
            </select>
          </label>

          <label className="block">
            <span className={label}>How can we help?</span>
            <textarea
              name="message"
              rows={4}
              placeholder="Tell us about your business and what you need…"
              className={field}
            />
            {fieldError("message")}
          </label>

          {/* Not for people. Hidden from sight and from screen readers, left
              out of the tab order, and anything in it marks the submission as
              a bot's. */}
          <div className="hidden" aria-hidden="true">
            <label>
              Website
              <input name="website" type="text" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={pending}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:cursor-wait disabled:bg-brand-600/80"
        >
          {pending ? (
            <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 animate-spin" fill="none">
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="2" opacity="0.3" />
              <path
                d="M8 1.5A6.5 6.5 0 0 1 14.5 8"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          ) : null}
          {pending ? "Sending…" : "Request Free Consultation"}
        </button>

        <p
          className="min-h-[1.25rem] text-center text-xs leading-relaxed text-slate-500 dark:text-slate-400"
          role="status"
        >
          {problem && problem.field === "form" ? (
            <span className="font-medium text-red-600 dark:text-red-400">{problem.message}</span>
          ) : (
            <>
              We reply within one business day. Prefer email? Write to{" "}
              <a href={`mailto:${CONTACT_EMAIL}`} className="underline">
                {CONTACT_EMAIL}
              </a>
              .
            </>
          )}
        </p>
      </form>
    </div>
  );
}
