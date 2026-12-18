import { redirect } from "next/navigation";
import { currentUserId } from "@/lib/auth";
import { withSectionScope } from "@/lib/company-scope";
import { connectMailbox } from "@/lib/email/gmail";
import { connectDrive } from "@/lib/google/connection";
import { writeAudit } from "@/lib/audit";
import { requestOrigin } from "@/lib/request-origin";

/**
 * OAuth callback (SPEC §10). `state` carries the company the connection is
 * for, and membership in that company is re-checked here — a callback URL is
 * not a capability.
 *
 * It may carry `:inbox` after the company, meaning the consent screen also
 * asked to read the mailbox and file to Drive (SPEC §8.2 extension). That
 * only decides where the person is sent back to; what was actually granted
 * is read off Google's reply and stored, never assumed from the request.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  if (error) redirect(`/settings/email?error=${encodeURIComponent(error)}`);
  if (!code || !state)
    redirect("/settings/email?error=Google%20returned%20no%20code");

  const userId = await currentUserId();
  if (!userId) redirect("/login");

  const [companyId, intent] = state.split(":");
  const forInbox = intent === "inbox";
  // Drive on its own: no mailbox is touched, and the row it writes is not the
  // mailbox's. A company sending through SMTP keeps sending through SMTP.
  const forDrive = intent === "drive";
  // Proves the caller may connect an account for this company.
  const scope = await withSectionScope(userId, companyId, "SETTINGS");
  const back = forInbox || forDrive ? "/receipts/settings" : "/settings/email";

  try {
    if (forDrive) {
      const connection = await connectDrive({
        companyId: scope.companyId,
        code,
        origin: requestOrigin(request.headers),
        userId,
      });
      await writeAudit({
        companyId: scope.companyId,
        userId,
        action: "drive.connected",
        entityType: "DriveConnection",
        entityId: connection.id,
        summary: connection.accountEmail,
      });
    } else {
      const connection = await connectMailbox({
        companyId: scope.companyId,
        code,
        origin: requestOrigin(request.headers),
        userId,
      });
      await writeAudit({
        companyId: scope.companyId,
        userId,
        action: "email.connected",
        entityType: "EmailConnection",
        entityId: connection.id,
        summary: connection.emailAddress,
      });
    }
  } catch (thrown) {
    const message =
      thrown instanceof Error ? thrown.message : "Could not connect";
    redirect(`${back}?error=${encodeURIComponent(message)}`);
  }

  redirect(`${back}?connected=1`);
}
