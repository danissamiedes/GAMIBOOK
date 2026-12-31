import { APP_NAME } from "@/lib/brand";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { currentUserId, signOut } from "@/lib/auth";
import { listUserCompanies, withCompanyScope } from "@/lib/company-scope";
import { resolveActiveCompanyId, setActiveCompany } from "@/lib/active-company";
import { CompanySwitcher } from "@/components/company-switcher";
import { Button } from "@/components/ui";
import { NavMenu, type NavGroup } from "@/components/nav-menu";
import { ClosedPeriodNotice } from "@/components/closed-period-notice";
import { themeAttribute } from "@/lib/company-theme";
import { canReadEnquiries } from "@/lib/marketing/enquiries";

/**
 * The accounting shell. Everything under it is OWNER/BOOKKEEPER territory:
 * middleware keeps consultant-only users out (SPEC §2), this layout re-checks
 * the role for the *active company*, and the data layer checks again per query.
 */
/**
 * Postings run inside a database transaction whose own ceiling is 20 seconds
 * (see db.ts). The function has to outlive that, or a slow posting is killed
 * mid-write by the platform instead of rolling back cleanly on its own timeout.
 */
export const maxDuration = 60;

export default async function AppLayout({ children }: { children: ReactNode }) {
  const userId = await currentUserId();
  if (!userId) redirect("/login");

  // Two independent questions — which companies, and which one is active — so
  // they go to the database together rather than one after the other. On a
  // host that is not sitting next to its database, a needless await is a
  // needless round trip, and the shell is on the critical path of every page.
  const [companies, activeCompanyId] = await Promise.all([
    listUserCompanies(userId),
    resolveActiveCompanyId(userId),
  ]);
  if (companies.length === 0) redirect("/no-access");
  if (!activeCompanyId) redirect("/no-access");

  const scope = await withCompanyScope(userId, activeCompanyId);
  // Website leads belong to the practice, not to a book, so this one link is
  // gated on the operator allow-list rather than on a role or a section.
  const seesEnquiries = await canReadEnquiries(userId);
  if (scope.role === "CONSULTANT") redirect("/time-clock");

  const active = companies.find((c) => c.id === activeCompanyId);
  if (active && !active.setupCompletedAt) redirect("/setup");

  async function switchCompany(companyId: string) {
    "use server";
    const uid = await currentUserId();
    if (!uid) redirect("/login");
    // Re-prove membership server-side before honouring the switch.
    await withCompanyScope(uid, companyId);
    await setActiveCompany(companyId);
  }

  async function endSession() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  /**
   * The nav, grouped as the business thinks of it rather than as the routes are
   * laid out. Each item keeps exactly the section check it had when these were
   * one flat row — regrouping must not widen or narrow what anyone can see.
   *
   * `only` drops the empty groups, so a bookkeeper with two sections gets two
   * menus rather than five, three of which open onto nothing.
   */
  const sales = scope.hasSection("SALES");
  const consultants = scope.hasSection("CONSULTANTS");
  const vendors = scope.hasSection("VENDORS");
  const payables = consultants || vendors;

  /**
   * The six things people come here to do. Every one of them is reachable
   * through its own section's menu as well — this group is a shortcut, not a
   * second set of screens, so each entry carries exactly the check the page it
   * opens already enforces.
   */
  const quickActions: NavGroup = {
    label: "Quick actions",
    items: only([
      vendors && { href: "/expenses/new?tab=bill", label: "Record bill" },
      vendors && { href: "/expenses/new", label: "Record direct expense" },
      // Paying is owner's or bookkeeper's work, which is what the page says.
      payables &&
        scope.hasRole("OWNER", "BOOKKEEPER") && {
          href: "/bill-payments#record",
          label: "Record bill payment",
        },
      sales && { href: "/invoices/new", label: "Record invoice" },
      sales && { href: "/sales-receipts/new", label: "Record sales receipt" },
      sales && { href: "/payments#record", label: "Record customer payment" },
      // Banking's two: money in that no document covers, and money out by
      // cheque. Both are everyday bookkeeping, so they belong on this menu.
      scope.hasSection("BANKING") && { href: "/banking/deposit", label: "Record direct deposit" },
      vendors && { href: "/banking/check", label: "Record check" },
    ]),
  };

  const groups: NavGroup[] = only([
    { label: "Dashboard", href: "/dashboard", items: [] },
    quickActions,
    {
      label: "Customers",
      items: only([
        sales && { href: "/customers", label: "Customers" },
        sales && { href: "/sales-orders", label: "Sales orders" },
        sales && { href: "/invoices", label: "Invoices" },
        sales && { href: "/invoices/recurring", label: "Recurring" },
        sales && { href: "/sales-receipts", label: "Sales receipts" },
        sales && { href: "/sales-receipts/import", label: "Import sales receipts" },
        sales && { href: "/payments", label: "Payments" },
        sales && { href: "/reports/sales-by-customer", label: "Sales by customer" },
        sales && { href: "/reports/open-invoices", label: "Open invoices" },
        sales && { href: "/reports/ar-aging", label: "A/R Aging" },
      ]),
    },
    {
      label: "Consultants",
      items: only([
        consultants && { href: "/consultants", label: "Consultants" },
        consultants && { href: "/work-orders", label: "Work orders" },
        consultants && { href: "/work-orders/send", label: "Send" },
        consultants && { href: "/consultant-bills", label: "Consultant bills" },
        consultants && { href: "/consultant-bills/import", label: "Import consultant bills" },
        // Paying is a payables act, so it needs both sections — but what is
        // paid is a consultant's bill, which is why it sits under them.
        consultants &&
          payables && { href: "/consultant-bills/pay", label: "Pay consultant bills" },
        // A consultant's credit note — same document as a vendor's, read in
        // whichever section the party belongs to (SPEC §8.5).
        consultants && {
          href: "/vendor-credits?party=consultant",
          label: "Consultant credits",
        },
        consultants && { href: "/timesheets", label: "Timesheets" },
      ]),
    },
    {
      label: "Vendors",
      items: only([
        vendors && { href: "/vendors", label: "Vendors" },
        // What has been ordered, before any of it is owed (SPEC §8.1a).
        vendors && { href: "/purchase-orders", label: "Purchase orders" },
        vendors && { href: "/purchase-orders/send", label: "Send purchase orders" },
        vendors && { href: "/expenses", label: "Expenses" },
        vendors && { href: "/expenses/import", label: "Import expenses" },
        vendors && { href: "/expenses/recurring", label: "Recurring bills" },
        vendors && { href: "/vendor-credits", label: "Vendor credits" },
        // A consultant's work order and a supplier's bill are settled the same
        // way, so these belong to whoever holds either section (SPEC §6).
        payables && { href: "/bill-payments", label: "Bill payments" },
        vendors && { href: "/reports/unpaid-bills", label: "Unpaid bills" },
        payables && { href: "/reports/ap-aging", label: "A/P Aging" },
      ]),
    },
    {
      label: "Banking",
      items: only([
        scope.hasSection("BANKING") && { href: "/banking", label: "Banking" },
        scope.hasSection("BANKING") && { href: "/banking/deposit", label: "Record deposit" },
        // Writing a cheque records spending, so it needs the section that
        // spending lives in — not Banking, which is accounts and statements.
        vendors && { href: "/banking/check", label: "Record check" },
        scope.hasSection("BANKING") && { href: "/banking/match", label: "Match" },
        scope.hasSection("BANKING") && { href: "/banking/reconcile", label: "Reconcile" },
      ]),
    },
    {
      label: "Reporting",
      items: only([
        scope.hasSection("REPORTS") && { href: "/reports/profit-loss", label: "P&L" },
        scope.hasSection("REPORTS") && {
          href: "/reports/profit-loss-monthly",
          label: "P&L by month",
        },
        scope.hasSection("REPORTS") && {
          href: "/reports/profit-loss-daily",
          label: "P&L by day",
        },
        scope.hasSection("REPORTS") && {
          href: "/reports/profit-loss-by-class",
          label: "P&L by class",
        },
        scope.hasSection("REPORTS") && { href: "/reports/balance-sheet", label: "Balance Sheet" },
        scope.hasSection("REPORTS") && { href: "/reports/trial-balance", label: "Trial Balance" },
        scope.hasSection("REPORTS") && { href: "/reports/general-ledger", label: "General Ledger" },
        // Correcting the coding is reporting work: it is done by whoever
        // reads the accounts, not by whoever typed the document (SPEC §18).
        scope.hasSection("REPORTS") && { href: "/reclassify", label: "Reclassify" },
        // Owners and bookkeepers only — the page says so too. Setting up mail
        // that leaves the building on a timer is not a viewing right.
        scope.hasSection("REPORTS") &&
          scope.hasRole("OWNER", "BOOKKEEPER") && {
            href: "/reports/schedules",
            label: "Email schedules",
          },
      ]),
    },
    {
      label: "Files",
      items: only([
        // Owners only. Hiding the link is not the control — the page enforces
        // it too — but a link that leads to a refusal is worse than no link.
        scope.role === "OWNER" &&
          scope.hasSection("VENDORS") && { href: "/receipts", label: "Receipt inbox" },
        // Where a book's forwarding address is set (SPEC §8.2 extension).
        scope.role === "OWNER" &&
          scope.hasSection("VENDORS") && { href: "/receipts/settings", label: "Receipt settings" },
      ]),
    },
    scope.hasSection("BOOKINGS") && {
      label: "Bookings",
      items: only([
        { href: "/bookings", label: "Bookings" },
        { href: "/bookings/units", label: "Units" },
        { href: "/bookings/rates", label: "Rates" },
        { href: "/bookings/settings", label: "Settings" },
      ]),
    },
    {
      label: "Other",
      items: only([
        // Everyone: a task board that hid itself from some members would be a
        // board nobody could rely on. Which tasks appear is filtered per person.
        { href: "/tasks", label: "Tasks" },
        scope.hasSection("REPORTS") && { href: "/journal", label: "Journal" },
        scope.hasSection("SETTINGS") && { href: "/accounts", label: "Accounts" },
        scope.hasSection("SETTINGS") && { href: "/classes", label: "Classes" },
        scope.hasSection("SETTINGS") && { href: "/settings/branding", label: "Branding" },
        scope.hasSection("SETTINGS") && { href: "/settings/email", label: "Email" },
        scope.hasSection("SETTINGS") && { href: "/settings/company", label: "Company" },
        { href: "/email-log", label: "Email log" },
        seesEnquiries && { href: "/enquiries", label: "Website enquiries" },
        scope.role === "OWNER" && { href: "/settings/users", label: "Users" },
        // Creating one is a grant of access — the creator becomes its owner —
        // so it sits with the other owner-only entries.
        scope.role === "OWNER" && { href: "/companies/new", label: "New company" },
        // Owners only, like Users: the page refuses anyone else, and a link
        // that leads to a refusal is worse than no link.
        scope.role === "OWNER" && { href: "/close-period", label: "Close Period" },
      ]),
    },
  ]).filter((group) => group.items.length > 0 || group.href);

  return (
    // The accent for whichever company is open. It scopes the `brand` variables
    // the whole app draws from, so no component knows this happened — see the
    // per-company blocks in globals.css.
    <div className="min-h-dvh" data-company-theme={active ? themeAttribute(active.theme) : undefined}>
      {/*
        Two rows, because they answer two different questions. The top one says
        *whose books these are* — the one thing that must never be in doubt when
        the same login holds several companies, and the reason the switcher sits
        at the far right where the eye ends rather than tucked beside the brand.
        The bottom one is navigation.

        A band so the chrome reads as chrome: the page below it is white, and
        the boundary is the ground changing rather than a rule doing all the
        work. The band is the company's accent at its palest, not a fixed grey,
        because "which book am I in?" is asked far more often than it is
        answered by reading the switcher — and a wrong answer puts a receipt in
        the wrong set of books. `data-company-theme` on the element below
        rescopes the accent variables, so this one class is every company's
        colour (SPEC §3).
      */}
      <header className="border-b border-brand-200 bg-brand-100 dark:border-brand-800 dark:bg-brand-950">
        <div className="mx-auto max-w-6xl px-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-3">
            <Link
              href="/dashboard"
              className="text-base font-bold tracking-tight text-brand-700 dark:text-brand-400"
            >
              {APP_NAME}
            </Link>
            <CompanySwitcher
              companies={companies.map((c) => ({
                id: c.id,
                name: c.name,
                baseCurrency: c.baseCurrency,
              }))}
              activeId={activeCompanyId}
              action={switchCompany}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-2 pt-1">
            {/* NavMenu carries flex-1, so Sign out lands hard right. */}
            <NavMenu groups={groups} />
            <form action={endSession}>
              <Button variant="ghost" type="submit">
                Sign out
              </Button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">
        {/* Above the page, not inside one form: every posting form in the app
            is covered, including ones added later (SPEC §4.2 rule 4). */}
        <ClosedPeriodNotice companyId={activeCompanyId} role={scope.role} />
        {children}
      </main>
    </div>
  );
}

/** Drops the `false` entries a conditional list leaves behind. */
function only<T>(entries: (T | false | null | undefined)[]): T[] {
  return entries.filter((entry): entry is T => Boolean(entry));
}
