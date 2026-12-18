import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "@/lib/email/crypto";
import {
  DRIVE_FILE_SCOPE,
  EmailNotConnectedError,
  GMAIL_INBOX_SCOPE,
  GMAIL_SEND_SCOPE,
} from "@/lib/email/gmail";
import {
  connectDrive,
  disconnectDrive as forget,
  driveAccessToken,
  driveAuthorizationUrl,
  driveConnected,
  driveConnection,
} from "@/lib/google/connection";
import { makeCompanyWithChart, makeUser, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

/**
 * Connecting Drive on its own (SPEC §8.2 extension).
 *
 * The point of this connection is what it does NOT ask for. A book that wants
 * its receipts filed should not have to hand over the mailbox, and a book
 * already sending through SMTP should not lose that password to get filing.
 * Both are asserted here, because both were true of the older single
 * connection and neither is obvious from reading the happy path.
 */
describe("the Drive-only connection", () => {
  let fixture: Fixture;
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("THE PICKLE FARM");
    const user = await makeUser("OWNER", fixture.company.id);
    userId = user.id;
    process.env.AUTH_GOOGLE_ID = "client-id.apps.googleusercontent.com";
    process.env.AUTH_GOOGLE_SECRET = "client-secret";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("the consent screen it sends people to", () => {
    const url = () =>
      new URL(
        driveAuthorizationUrl({ origin: "https://gamibook.com", companyId: "company-1" }),
      );

    it("asks for drive.file and nothing to do with mail", () => {
      const scopes = (url().searchParams.get("scope") ?? "").split(" ");
      expect(scopes).toContain(DRIVE_FILE_SCOPE);
      expect(scopes).not.toContain(GMAIL_SEND_SCOPE);
      expect(scopes).not.toContain(GMAIL_INBOX_SCOPE);
      expect(scopes.filter((scope) => scope.includes("gmail"))).toEqual([]);
    });

    it("does not quietly fold in scopes granted some other time", () => {
      expect(url().searchParams.get("include_granted_scopes")).toBeNull();
    });

    it("asks for a refresh token, and says which company and why", () => {
      expect(url().searchParams.get("access_type")).toBe("offline");
      expect(url().searchParams.get("prompt")).toBe("consent");
      expect(url().searchParams.get("state")).toBe("company-1:drive");
    });
  });

  /** Google answering the code exchange, with whatever it says it granted. */
  function stubExchange(options: { scope?: string; refresh?: string | null } = {}) {
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return json({
          access_token: "access-token",
          refresh_token: options.refresh === null ? undefined : (options.refresh ?? "refresh-1"),
          scope: options.scope ?? `${DRIVE_FILE_SCOPE} openid email`,
          expires_in: 3600,
        });
      }
      if (url.startsWith("https://www.googleapis.com/oauth2/v3/userinfo")) {
        return json({ email: "books@bookkeepingpoint.test" });
      }
      throw new Error(`Unstubbed call to ${url}`);
    });
  }

  const connect = () =>
    connectDrive({
      companyId: fixture.company.id,
      code: "auth-code",
      origin: "https://gamibook.com",
      userId,
    });

  it("stores the grant against the company, token sealed", async () => {
    stubExchange();
    const connection = await connect();
    expect(connection.accountEmail).toBe("books@bookkeepingpoint.test");
    expect(connection.refreshTokenCiphertext).not.toContain("refresh-1");
    expect(connection.needsReconnectAt).toBeNull();
    expect(await driveConnected(fixture.company.id)).toBe(true);
  });

  it("leaves an SMTP mailbox and its password untouched", async () => {
    const sealed = encryptSecret("smtp-password");
    await prisma.emailConnection.create({
      data: {
        companyId: fixture.company.id,
        provider: "SMTP",
        emailAddress: "books@bookkeepingpoint.test",
        smtpHost: "smtp.example.test",
        smtpPasswordCiphertext: sealed.ciphertext,
        smtpPasswordKey: sealed.encryptedDataKey,
        scope: "",
      },
    });

    stubExchange();
    await connect();

    const mailbox = await prisma.emailConnection.findUniqueOrThrow({
      where: { companyId: fixture.company.id },
    });
    expect(mailbox.provider).toBe("SMTP");
    expect(mailbox.smtpPasswordCiphertext).toBe(sealed.ciphertext);
  });

  it("refuses a grant that came back without Drive", async () => {
    stubExchange({ scope: "openid email" });
    await expect(connect()).rejects.toThrow(/Drive access was not granted/);
    expect(await driveConnection(fixture.company.id)).toBeNull();
  });

  it("refuses a grant with no refresh token, which would work once and then stop", async () => {
    stubExchange({ refresh: null });
    await expect(connect()).rejects.toThrow(/refresh token/);
  });

  describe("getting a token to file with", () => {
    it("uses the book's own Drive connection", async () => {
      stubExchange();
      await connect();
      expect(await driveAccessToken(fixture.company.id)).toBe("access-token");
    });

    it("falls back to a mailbox grant that already covers Drive", async () => {
      const sealed = encryptSecret("mailbox-refresh");
      await prisma.emailConnection.create({
        data: {
          companyId: fixture.company.id,
          provider: "GOOGLE",
          emailAddress: "docs@bookkeepingpoint.test",
          refreshTokenCiphertext: sealed.ciphertext,
          encryptedDataKey: sealed.encryptedDataKey,
          scope: [GMAIL_SEND_SCOPE, GMAIL_INBOX_SCOPE, DRIVE_FILE_SCOPE].join(" "),
        },
      });
      stubExchange();
      expect(await driveAccessToken(fixture.company.id)).toBe("access-token");
      expect(await driveConnected(fixture.company.id)).toBe(true);
    });

    it("tells an unconnected book to connect Drive, not a mailbox", async () => {
      stubExchange();
      await expect(driveAccessToken(fixture.company.id)).rejects.toThrow(
        /not connected to Google Drive/,
      );
      await expect(driveAccessToken(fixture.company.id)).rejects.toBeInstanceOf(
        EmailNotConnectedError,
      );
      expect(await driveConnected(fixture.company.id)).toBe(false);
    });
  });

  it("forgets the grant without touching the mailbox", async () => {
    const sealed = encryptSecret("mailbox-refresh");
    await prisma.emailConnection.create({
      data: {
        companyId: fixture.company.id,
        provider: "GOOGLE",
        emailAddress: "docs@bookkeepingpoint.test",
        refreshTokenCiphertext: sealed.ciphertext,
        encryptedDataKey: sealed.encryptedDataKey,
        scope: GMAIL_SEND_SCOPE,
      },
    });
    stubExchange();
    await connect();

    await forget(fixture.company.id);
    expect(await driveConnection(fixture.company.id)).toBeNull();
    expect(
      await prisma.emailConnection.findUnique({ where: { companyId: fixture.company.id } }),
    ).not.toBeNull();
  });

  it("is idempotent: connecting again replaces the grant rather than adding one", async () => {
    stubExchange();
    const first = await connect();
    const second = await connect();
    expect(second.id).toBe(first.id);
    expect(await prisma.driveConnection.count()).toBe(1);
  });

  it("marks itself for reconnection when Google rejects the refresh token", async () => {
    stubExchange();
    await connect();

    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(driveAccessToken(fixture.company.id)).rejects.toThrow();

    const row = await prisma.driveConnection.findUniqueOrThrow({
      where: { companyId: fixture.company.id },
    });
    expect(row.needsReconnectAt).not.toBeNull();
    expect(row.lastError).toBeTruthy();
  });
});
