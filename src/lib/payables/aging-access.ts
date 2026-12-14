import type { VendorKind } from "@prisma/client";
import { companyScope } from "@/lib/session-scope";

/**
 * Who may see which side of the A/P aging (SPEC §2.1, §18).
 *
 * The page, its CSV and its PDF all have to agree about this, and an export
 * route that forgot the kind filter would hand a consultant-only viewer the
 * whole payables ledger. So the rule lives once: a viewer holding only one
 * section is pinned to that kind whatever the URL asks for, and a viewer
 * holding neither gets nothing at all.
 */

export type ApAgingAccess = {
  companyId: string;
  /** Null means both sides — only a viewer holding both sections gets it. */
  kind: VendorKind | null;
  seesConsultants: boolean;
  seesVendors: boolean;
};

/** Null when the viewer may not see payables aging at all. */
export async function apAgingAccess(
  requestedKind: string | null | undefined,
): Promise<ApAgingAccess | null> {
  const scope = await companyScope();
  scope.requireRole("OWNER", "BOOKKEEPER");

  const seesConsultants = scope.hasSection("CONSULTANTS");
  const seesVendors = scope.hasSection("VENDORS");
  if (!seesConsultants && !seesVendors) return null;

  const requested =
    requestedKind === "CONSULTANT" || requestedKind === "REGULAR" ? requestedKind : null;
  const kind: VendorKind | null = !seesConsultants
    ? "REGULAR"
    : !seesVendors
      ? "CONSULTANT"
      : requested;

  return { companyId: scope.companyId, kind, seesConsultants, seesVendors };
}
