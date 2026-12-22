"use server";

import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { isSupportedCurrency } from "@/lib/currency";

/**
 * Adding a party without leaving the document you are typing (SPEC §8.2).
 *
 * The screen that needs this is the one where a receipt is in your hand and
 * the vendor is not on the list yet, or a customer is on the phone wanting an
 * invoice. Sending somebody to the Vendors or Customers section means losing
 * the date, the reference and the lines they have already typed, so they type
 * the document against the wrong party instead, or write it on a sticky note.
 * Neither is a filing system.
 *
 * It creates the same row the full form does, with the same audit line, and
 * only the two fields an expense actually needs: the name, and the currency
 * the vendor bills in. Everything else — terms, address, the email settings —
 * has a sensible default and a page of its own to be set on later.
 *
 * It does not redirect and does not revalidate. The action's answer is its
 * return value, and the half-filled form it was called from stays exactly as
 * it was: that is the whole point of it.
 */

export type PartyKind = "REGULAR" | "CONSULTANT" | "CUSTOMER";

export type QuickAddResult =
  | { ok: true; id: string; name: string; defaultCurrency: string; existed: boolean }
  | { ok: false; error: string };

const SECTIONS = {
  REGULAR: "VENDORS",
  CONSULTANT: "CONSULTANTS",
  CUSTOMER: "SALES",
} as const;

const NOUNS = { REGULAR: "vendor", CONSULTANT: "consultant", CUSTOMER: "customer" } as const;

export async function quickAddParty(input: {
  kind: PartyKind;
  name: string;
  defaultCurrency: string;
}): Promise<QuickAddResult> {
  // A Server Action is a public endpoint whatever the page around it renders,
  // so the section is checked here rather than trusted from the caller. A
  // consultant is not a vendor and a customer is neither: three sections,
  // and which one is checked follows the kind being added.
  const kind: PartyKind = input.kind === "CONSULTANT" || input.kind === "CUSTOMER"
    ? input.kind
    : "REGULAR";
  const scope = await sectionScope(SECTIONS[kind]);

  const name = String(input.name ?? "").trim();
  const currency = String(input.defaultCurrency ?? "").toUpperCase();
  const what = NOUNS[kind];

  if (!name) return { ok: false, error: "Give the name a value." };
  if (name.length > 200) return { ok: false, error: "That name is too long." };
  if (!isSupportedCurrency(currency)) return { ok: false, error: "Pick a currency." };

  // Typing a name that is already on the list is not a request for a second
  // copy of it. Two vendors spelled the same are a reconciliation problem
  // later and nobody means to make one.
  const picked = { id: true, name: true, defaultCurrency: true } as const;

  const existing =
    kind === "CUSTOMER"
      ? await prisma.customer.findFirst({
          where: {
            companyId: scope.companyId,
            isActive: true,
            name: { equals: name, mode: "insensitive" },
          },
          select: picked,
        })
      : await prisma.vendor.findFirst({
          where: {
            companyId: scope.companyId,
            kind,
            isActive: true,
            name: { equals: name, mode: "insensitive" },
          },
          select: picked,
        });
  if (existing) return { ok: true, ...existing, existed: true };

  const party =
    kind === "CUSTOMER"
      ? await prisma.customer.create({
          data: {
            companyId: scope.companyId,
            name,
            emails: [],
            defaultCurrency: currency,
            paymentTermsDays: 30,
          },
          select: picked,
        })
      : await prisma.vendor.create({
          data: {
            companyId: scope.companyId,
            kind,
            name,
            defaultCurrency: currency,
            paymentTermsDays: kind === "CONSULTANT" ? 15 : 30,
            // Nothing is emailed to a supplier added mid-task. A customer
            // keeps the usual setting: with no address on file nothing can
            // go out anyway, and this is the one that governs reminders.
            sendEmails: false,
          },
          select: picked,
        });

  await writeAudit({
    companyId: scope.companyId,
    userId: scope.userId,
    action: `${what}.created`,
    entityType: kind === "CUSTOMER" ? "Customer" : "Vendor",
    entityId: party.id,
    summary: `${name} — added while typing a document`,
  });

  return { ok: true, ...party, existed: false };
}
