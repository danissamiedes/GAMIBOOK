import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/email/crypto";
import {
  DRIVE_FILE_SCOPE,
  EmailNotConnectedError,
  EmailSendError,
  googleAccessToken,
  oauthRedirectUri,
  postToken,
} from "@/lib/email/gmail";

/**
 * Connecting a company's Google Drive, and nothing else (SPEC §8.2 extension).
 *
 * Separate from the mailbox on purpose, in two directions. A book that sends
 * its mail through SMTP keeps doing so — connecting Drive used to mean
 * overwriting the mailbox row, password and all. And a book that wants
 * receipts filed no longer has to grant Gmail read access to get it: the
 * consent screen here asks for `drive.file` and nothing more.
 *
 * `drive.file` is the narrowest Drive scope there is. An app holding it can
 * see only the files it created itself — not by agreement, but because Google
 * refuses every request for anything else. The folder GAMIBOOK makes for a
 * company is therefore the whole of what GAMIBOOK can reach in that Drive,
 * however much else is in there.
 */

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v3/userinfo";

/** The consent URL. `prompt=consent` so a refresh token always comes back. */
export function driveAuthorizationUrl(options: { origin: string; companyId: string }): string {
  const params = new URLSearchParams({
    client_id: process.env.AUTH_GOOGLE_ID ?? "",
    redirect_uri: oauthRedirectUri(options.origin),
    response_type: "code",
    // `openid email` only so the screen can say whose Drive this is. No Gmail
    // scope of any kind: this connection cannot read, send or label mail.
    scope: [DRIVE_FILE_SCOPE, "openid", "email"].join(" "),
    access_type: "offline",
    prompt: "consent",
    // Deliberately absent: `include_granted_scopes`, which would quietly fold
    // in whatever this account granted some other time. What is asked for
    // here is all there is.
    state: `${options.companyId}:drive`,
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

/** Exchange the code and store the grant against the company. */
export async function connectDrive(options: {
  companyId: string;
  code: string;
  origin: string;
  userId: string;
}) {
  const tokens = await postToken({
    code: options.code,
    client_id: process.env.AUTH_GOOGLE_ID ?? "",
    client_secret: process.env.AUTH_GOOGLE_SECRET ?? "",
    redirect_uri: oauthRedirectUri(options.origin),
    grant_type: "authorization_code",
  });

  if (!tokens.refresh_token) {
    throw new EmailSendError(
      "Google did not return a refresh token. Remove this app's access in your Google account and connect again.",
      false,
    );
  }
  if (!(tokens.scope ?? "").split(/\s+/).includes(DRIVE_FILE_SCOPE)) {
    throw new EmailSendError(
      "Drive access was not granted. Connect again and leave the Drive permission ticked.",
      false,
    );
  }

  const profile = await fetch(USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  const { email } = (await profile.json()) as { email?: string };

  const sealed = encryptSecret(tokens.refresh_token);
  const shared = {
    accountEmail: email ?? "unknown",
    refreshTokenCiphertext: sealed.ciphertext,
    encryptedDataKey: sealed.encryptedDataKey,
    scope: tokens.scope ?? DRIVE_FILE_SCOPE,
    connectedByUserId: options.userId,
    needsReconnectAt: null,
    lastError: null,
  };

  return prisma.driveConnection.upsert({
    where: { companyId: options.companyId },
    create: { companyId: options.companyId, ...shared },
    update: shared,
  });
}

export async function driveConnection(companyId: string) {
  return prisma.driveConnection.findUnique({ where: { companyId } });
}

/**
 * Forget the grant.
 *
 * The folder and everything in it stay exactly where they are — they are the
 * person's own files in their own Drive, and disconnecting an app is not a
 * reason to touch them. The id of the folder is kept too, so reconnecting the
 * same account picks the same folder back up rather than making a second one.
 */
export async function disconnectDrive(companyId: string) {
  await prisma.driveConnection.deleteMany({ where: { companyId } });
}

/**
 * An access token for filing this company's receipts.
 *
 * The Drive-only connection first. Failing that, the mailbox connection, but
 * only when the grant it holds actually covers Drive — which it does for every
 * book that switched on bills by email before this existed, and those should
 * not have to connect a second time to keep working.
 */
export async function driveAccessToken(companyId: string): Promise<string> {
  const connection = await prisma.driveConnection.findUnique({ where: { companyId } });
  if (!connection) {
    // Nothing of its own: fall back to the mailbox grant, for the books that
    // switched on bills by email before a Drive-only connection existed.
    try {
      return await googleAccessToken(companyId);
    } catch (error) {
      // "No Google mailbox" is the wrong thing to tell someone who only wants
      // receipts filed. Point them at the connection they actually need.
      if (error instanceof EmailNotConnectedError) {
        throw new EmailNotConnectedError(
          "This book is not connected to Google Drive. Connect it under Receipts \u2192 Bills by email.",
        );
      }
      throw error;
    }
  }

  const refreshToken = decryptSecret({
    ciphertext: connection.refreshTokenCiphertext,
    encryptedDataKey: connection.encryptedDataKey,
  });

  try {
    const tokens = await postToken({
      refresh_token: refreshToken,
      client_id: process.env.AUTH_GOOGLE_ID ?? "",
      client_secret: process.env.AUTH_GOOGLE_SECRET ?? "",
      grant_type: "refresh_token",
    });
    if (!tokens.access_token) throw new EmailSendError("Google returned no access token", true);
    return tokens.access_token;
  } catch (error) {
    // A revoked grant is not a transient failure: somebody has to reconnect,
    // and the screen must say so rather than filing silently failing for ever.
    if (error instanceof EmailSendError && !error.transient) {
      await prisma.driveConnection.update({
        where: { companyId },
        data: { needsReconnectAt: new Date(), lastError: error.message },
      });
    }
    throw error;
  }
}

/** Whether this company can file to Drive at all, by either route. */
export async function driveConnected(companyId: string): Promise<boolean> {
  const own = await prisma.driveConnection.findUnique({
    where: { companyId },
    select: { id: true },
  });
  if (own) return true;
  const mailbox = await prisma.emailConnection.findUnique({
    where: { companyId },
    select: { provider: true, scope: true, refreshTokenCiphertext: true },
  });
  return Boolean(
    mailbox?.provider === "GOOGLE" &&
      mailbox.refreshTokenCiphertext &&
      mailbox.scope.split(/\s+/).includes(DRIVE_FILE_SCOPE),
  );
}

export { EmailNotConnectedError };
