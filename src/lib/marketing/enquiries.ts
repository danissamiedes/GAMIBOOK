import { createHash } from "node:crypto";
import type { WebsiteEnquiry } from "@prisma/client";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { sendEmail } from "@/lib/email/send";
import { CONTACT_EMAIL } from "@/components/marketing/content";

/**
 * Enquiries from the public contact form.
 *
 * The form used to open the visitor's mail client with the message composed.
 * Nothing was stored, nothing was sent, and the enquiry existed only if the
 * visitor had a mail client configured and pressed send in it. People who
 * would have become clients closed the tab instead.
 *
 * It now posts. Two rules follow from that, and they are the whole design:
 *
 * **The row is written before any mail is attempted.** A lead that depends on
 * a mailbox working at both ends is a lead that can be lost silently, and a
 * sales enquiry is the one thing in this application that cannot be allowed to
 * disappear. The emails are a convenience on top of a record that already
 * exists; when they fail, the reason is stored and the screen offers to try
 * again.
 *
 * **It is an unauthenticated write, so it is treated as hostile.** Lengths are
 * capped, the shape of each field is checked, a hidden field catches the
 * simplest bots, and both the single source and the form as a whole are rate
 * limited. None of that makes it abuse-proof; it makes abuse bounded and
 * visible.
 */

/** Long enough for a real message, short enough that nobody stores a novel. */
export const LIMITS = {
  name: 120,
  email: 254,
  business: 160,
  plan: 120,
  system: 120,
  message: 4000,
} as const;

export type EnquiryInput = {
  name: string;
  email: string;
  business: string;
  plan: string;
  system: string;
  message: string;
};

export type EnquiryProblem = { field: keyof EnquiryInput | "form"; message: string };

/**
 * Shallow on purpose — a local part, an @, a dotted domain. Anything stricter
 * turns away addresses that work, and the only real proof is a reply.
 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export function validateEnquiry(input: EnquiryInput): EnquiryProblem | null {
  if (!input.name.trim()) return { field: "name", message: "Please give us your name." };
  if (!input.email.trim()) return { field: "email", message: "Please give us an email address." };
  if (!EMAIL_SHAPE.test(input.email.trim())) {
    return { field: "email", message: "That does not look like an email address." };
  }
  for (const [field, limit] of Object.entries(LIMITS) as [keyof EnquiryInput, number][]) {
    if (input[field].length > limit) {
      return { field, message: `That is longer than we can store (${limit} characters).` };
    }
  }
  // A line break in a name or an address is somebody trying to write their own
  // email headers. There is no legitimate version of it.
  if (/[\r\n]/.test(input.name + input.email + input.business)) {
    return { field: "form", message: "Those details contain something we cannot accept." };
  }
  return null;
}

/** A visitor's address, recorded as a fingerprint rather than as an address. */
export function hashIp(ip: string): string {
  return createHash("sha256")
    .update(`${process.env.AUTH_SECRET ?? "enquiry"}:${ip}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Who may read the enquiries inside the app.
 *
 * An allow-list of addresses in the environment, not a role. Roles belong to a
 * book, and these leads belong to the practice that runs the website: an owner
 * of some future subscriber's company has no business reading them, and would
 * if this were gated on being an owner of anything.
 *
 * Unset means nobody — the screen is closed rather than open. A sales pipeline
 * is not something to expose by forgetting to configure it.
 */
export function enquiryAdminEmails(): string[] {
  return (process.env.ENQUIRY_ADMIN_EMAILS ?? "")
    .split(/[,;\s]+/)
    .map((address) => address.trim().toLowerCase())
    .filter(Boolean);
}

export async function canReadEnquiries(userId: string | null | undefined): Promise<boolean> {
  const allowed = enquiryAdminEmails();
  if (!userId || allowed.length === 0) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, isActive: true },
  });
  return Boolean(user?.isActive) && allowed.includes((user?.email ?? "").toLowerCase());
}

/**
 * Which book's mailbox the enquiry mail goes out through.
 *
 * Every send in this application belongs to a company, because every mailbox
 * does. A website enquiry belongs to none of them, so one has to be named, and
 * the rule is deliberately narrow:
 *
 * 1. `ENQUIRY_FROM_COMPANY_ID`, if it is set and that company has a mailbox.
 * 2. Otherwise the company whose connected mailbox **is** the contact address
 *    on the website. If support@ is the address visitors write to, it is the
 *    address that should write back.
 *
 * There is no third rule. Falling back to "any book with a mailbox" would mean
 * answering a sales enquiry from a client's own address, which is worse than
 * not answering it by machine at all.
 */
export async function sendingCompanyId(): Promise<string | null> {
  const configured = process.env.ENQUIRY_FROM_COMPANY_ID?.trim();
  if (configured) {
    const connection = await prisma.emailConnection.findUnique({
      where: { companyId: configured },
      select: { companyId: true },
    });
    if (connection) return connection.companyId;
  }

  const match = await prisma.emailConnection.findFirst({
    where: { emailAddress: { equals: CONTACT_EMAIL, mode: "insensitive" } },
    select: { companyId: true },
    orderBy: { connectedAt: "asc" },
  });
  return match?.companyId ?? null;
}

function detailLines(enquiry: WebsiteEnquiry): string[] {
  return [
    `Name:     ${enquiry.name}`,
    `Email:    ${enquiry.email}`,
    `Business: ${enquiry.business || "(not given)"}`,
    `Plan:     ${enquiry.plan}`,
    `System:   ${enquiry.system}`,
  ];
}

/**
 * Tell the practice, and tell the visitor.
 *
 * Never throws: the enquiry is already saved, and a send that fails must leave
 * a reason on the row rather than take the submission down with it. The
 * visitor's acknowledgement is attempted even when the notification failed,
 * and the other way round — they are two different promises.
 *
 * `acknowledged` is whether a message really reached the visitor. A dry run
 * does not count, however green the log row looks: EMAIL_DRY_RUN stamps a send
 * SENT and puts nothing on the wire, which is the right behaviour for a
 * development machine and a lie if the page repeats it to a stranger.
 */
export async function notifyEnquiry(
  enquiry: WebsiteEnquiry,
): Promise<{ enquiry: WebsiteEnquiry; acknowledged: boolean }> {
  const companyId = await sendingCompanyId();
  if (!companyId) {
    const updated = await prisma.websiteEnquiry.update({
      where: { id: enquiry.id },
      data: {
        mailProblem:
          `No mailbox is connected for ${CONTACT_EMAIL}, so nothing was emailed. ` +
          "The enquiry is safe here — connect the mailbox and resend.",
      },
    });
    return { enquiry: updated, acknowledged: false };
  }

  const problems: string[] = [];
  let notifiedEmailLogId: string | null = null;
  let acknowledgedEmailLogId: string | null = null;
  let wasDryRun = false;

  try {
    const sent = await sendEmail({
      companyId,
      email: {
        to: [CONTACT_EMAIL],
        cc: [],
        subject: `New consultation request${enquiry.business ? ` — ${enquiry.business}` : ""}`,
        body: [
          `${enquiry.name} asked for a free consultation through the website.`,
          "",
          ...detailLines(enquiry),
          "",
          enquiry.message || "(no message)",
          "",
          // The address to answer, said plainly: this arrives from the
          // practice's own mailbox, so hitting reply would write to itself.
          `Reply to ${enquiry.email} — a reply to this message comes back to us.`,
        ].join("\n"),
        attachments: [],
        relatedType: "websiteEnquiry",
        relatedId: enquiry.id,
        recipientName: enquiry.name,
      },
    });
    if (sent.status === "SENT") notifiedEmailLogId = sent.emailLogId;
    else problems.push(`The notification to ${CONTACT_EMAIL} failed: ${sent.error ?? "unknown"}`);
    if (sent.dryRun) wasDryRun = true;
  } catch (error) {
    problems.push(
      `The notification to ${CONTACT_EMAIL} failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  try {
    const sent = await sendEmail({
      companyId,
      email: {
        to: [enquiry.email],
        cc: [],
        subject: "We've got your message — GAMIBOOK",
        body: [
          `Hi ${enquiry.name.split(/\s+/)[0]},`,
          "",
          "Thanks for getting in touch. Your enquiry has reached us and a person " +
            "will reply within one business day to set up your free consultation.",
          "",
          "Here is what you sent, so you have a copy:",
          "",
          ...detailLines(enquiry),
          "",
          enquiry.message || "(no message)",
          "",
          "If anything above is wrong, just reply to this email and tell us.",
        ].join("\n"),
        attachments: [],
        relatedType: "websiteEnquiry",
        relatedId: enquiry.id,
        recipientName: enquiry.name,
      },
    });
    if (sent.status === "SENT") acknowledgedEmailLogId = sent.emailLogId;
    else problems.push(`The acknowledgement to ${enquiry.email} failed: ${sent.error ?? "unknown"}`);
    if (sent.dryRun) wasDryRun = true;
  } catch (error) {
    problems.push(
      `The acknowledgement to ${enquiry.email} failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  // Said on the enquiry itself, not only on the settings screen. Somebody
  // looking at a lead that claims it was emailed, while the inbox it was
  // supposedly sent to is empty, has no way to tell which of the two is wrong.
  if (wasDryRun) {
    problems.push(
      "EMAIL_DRY_RUN is on, so the messages were written to the email log and " +
        "nothing actually left the server. Turn it off in the environment and resend.",
    );
  }

  const updated = await prisma.websiteEnquiry.update({
    where: { id: enquiry.id },
    data: {
      notifiedEmailLogId,
      acknowledgedEmailLogId,
      mailProblem: problems.length > 0 ? problems.join(" ").slice(0, 1000) : null,
    },
  });
  return { enquiry: updated, acknowledged: acknowledgedEmailLogId !== null && !wasDryRun };
}

export type SubmitResult =
  | {
      ok: true;
      enquiryId: string;
      /**
       * Whether the visitor's own copy actually went. The page says so only
       * when it did: promising an email that a disconnected mailbox never
       * sent is how somebody ends up waiting for a confirmation instead of
       * writing again.
       */
      acknowledged: boolean;
    }
  | { ok: false; problem: EnquiryProblem };

/** How many one source may send in an hour, and how many the form takes in all. */
const PER_SOURCE = 5;
const OVERALL = 60;

/**
 * Record an enquiry, then try to tell somebody about it.
 *
 * The mail is awaited rather than left running: a serverless invocation can be
 * frozen the moment its response is returned, and a promise nobody waited for
 * is a promise that may never finish. A few hundred milliseconds of the
 * visitor's time is a fair price for an acknowledgement that actually arrives.
 */
export async function submitEnquiry(options: {
  input: EnquiryInput;
  ip: string;
  /** The hidden field no human fills in. Anything in it is a bot. */
  trap?: string;
}): Promise<SubmitResult> {
  if (options.trap?.trim()) {
    // Answered as though it worked. A bot told it failed tries again; a bot
    // told it succeeded goes away, and nothing was stored either way.
    return { ok: true, enquiryId: "", acknowledged: false };
  }

  const input: EnquiryInput = {
    name: options.input.name.trim(),
    email: options.input.email.trim(),
    business: options.input.business.trim(),
    plan: options.input.plan.trim(),
    system: options.input.system.trim(),
    message: options.input.message.trim(),
  };

  const problem = validateEnquiry(input);
  if (problem) return { ok: false, problem };

  const ipHash = hashIp(options.ip);
  const perSource = await rateLimit(`enquiry:${ipHash}`, PER_SOURCE, 3600);
  if (!perSource.ok) {
    return {
      ok: false,
      problem: {
        field: "form",
        message: `That is several enquiries in a row. Email ${CONTACT_EMAIL} directly and we will pick it up.`,
      },
    };
  }
  // A ceiling on the form as a whole, so a flood from many addresses cannot
  // fill the table or the mailbox. Generous enough that a real week of real
  // enquiries never reaches it.
  const overall = await rateLimit("enquiry:all", OVERALL, 3600);
  if (!overall.ok) {
    return {
      ok: false,
      problem: {
        field: "form",
        message: `We are getting an unusual amount of traffic. Email ${CONTACT_EMAIL} directly and we will pick it up.`,
      },
    };
  }

  const enquiry = await prisma.websiteEnquiry.create({
    data: {
      name: input.name,
      email: input.email,
      business: input.business || null,
      plan: input.plan || "Not sure yet",
      system: input.system || "Not sure yet",
      message: input.message || null,
      ipHash,
    },
  });

  const notified = await notifyEnquiry(enquiry);
  return { ok: true, enquiryId: enquiry.id, acknowledged: notified.acknowledged };
}
