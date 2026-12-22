"use server";

import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { writeAudit } from "@/lib/audit";
import { isSupportedCurrency } from "@/lib/currency";

/**
 * Adding a vendor without leaving the expense you are recording (SPEC §8.2).
 *
 * The screen that needs this is the one where a receipt is in your hand and
 * the vendor is not on the list yet. Sending somebody to the Vendors section
 * means losing the date, the reference and the coding they have already
 * typed, so they type the expense against the wrong vendor instead, or write
 * it on a sticky note. Neither is a filing system.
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

export type QuickAddResult =
  | { ok: true; id: string; name: string; defaultCurrency: string; existed: boolean }
  | { ok: false; error: string };

export async function quickAddParty(input: {
  kind: "REGULAR" | "CONSULTANT";
  name: string;
  defaultCurrency: string;
}): Promise<QuickAddResult> {
  // A Server Action is a public endpoint whatever the page around it renders,
  // so the section is checked here rather than trusted from the caller. A
  // consultant is not a vendor for permissions: they are different sections.
  const scope = await sectionScope(input.kind === "CONSULTANT" ? "CONSULTANTS" : "VENDORS");

  const name = String(input.name ?? "").trim();
  const currency = String(input.defaultCurrency ?? "").toUpperCase();
  const what = input.kind === "CONSULTANT" ? "consultant" : "vendor";

  if (!name) return { ok: false, error: "Give the name a value." };
  if (name.length > 200) return { ok: false, error: "That name is too long." };
  if (!isSupportedCurrency(currency)) return { ok: false, error: "Pick a currency." };

  // Typing a name that is already on the list is not a request for a second
  // copy of it. Two vendors spelled the same are a reconciliation problem
  // later and nobody means to make one.
  const existing = await prisma.vendor.findFirst({
    where: {
      companyId: scope.companyId,
      kind: input.kind,
      isActive: true,
      name: { equals: name, mode: "insensitive" },
    },
    select: { id: true, name: true, defaultCurrency: true },
  });
  if (existing) return { ok: true, ...existing, existed: true };

  const party = await prisma.vendor.create({
    data: {
      companyId: scope.companyId,
      kind: input.kind,
      name,
      defaultCurrency: currency,
      paymentTermsDays: input.kind === "CONSULTANT" ? 15 : 30,
      // Nothing is emailed to somebody added in the middle of another task.
      sendEmails: false,
    },
    select: { id: true, name: true, defaultCurrency: true },
  });

  await writeAudit({
    companyId: scope.companyId,
    userId: scope.userId,
    action: `${what}.created`,
    entityType: "Vendor",
    entityId: party.id,
    summary: `${name} — added while recording an expense`,
  });

  return { ok: true, ...party, existed: false };
}
