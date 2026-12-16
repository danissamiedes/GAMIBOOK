import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  canReadEnquiries,
  enquiryAdminEmails,
  hashIp,
  sendingCompanyId,
  submitEnquiry,
  validateEnquiry,
  type EnquiryInput,
} from "@/lib/marketing/enquiries";
import { CONTACT_EMAIL } from "@/components/marketing/content";
import { makeCompanyWithChart, makeUser, prisma, resetDatabase } from "./helpers";

type Fixture = Awaited<ReturnType<typeof makeCompanyWithChart>>;

const input = (overrides: Partial<EnquiryInput> = {}): EnquiryInput => ({
  name: "Jane Doe",
  email: "jane@acme.test",
  business: "Acme LLC",
  plan: "Growth — $500/week",
  system: "Not sure yet",
  message: "We need our books tidied up.",
  ...overrides,
});

describe("website enquiries — what the form is allowed to say", () => {
  it("insists on a name and an address that looks like one", () => {
    expect(validateEnquiry(input())).toBeNull();
    expect(validateEnquiry(input({ name: "  " }))?.field).toBe("name");
    expect(validateEnquiry(input({ email: "" }))?.field).toBe("email");
    expect(validateEnquiry(input({ email: "jane@acme" }))?.field).toBe("email");
  });

  it("caps the lengths rather than storing whatever arrives", () => {
    const problem = validateEnquiry(input({ message: "x".repeat(4001) }));
    expect(problem?.field).toBe("message");
    expect(validateEnquiry(input({ message: "x".repeat(4000) }))).toBeNull();
  });

  it("refuses a line break in a name or address, which is header injection", () => {
    expect(validateEnquiry(input({ name: "Jane\r\nBcc: everyone@example.com" }))?.field).toBe("form");
    // An address with a newline in it fails the address check first, which is
    // the more useful thing to tell somebody who simply pasted badly.
    expect(validateEnquiry(input({ email: "jane@acme.test\nX: y" }))?.field).toBe("email");
  });

  it("fingerprints an address instead of keeping it", () => {
    expect(hashIp("203.0.113.5")).toBe(hashIp("203.0.113.5"));
    expect(hashIp("203.0.113.5")).not.toBe(hashIp("203.0.113.6"));
    expect(hashIp("203.0.113.5")).not.toContain("203.0.113.5");
  });
});

describe("website enquiries — who may read them", () => {
  let fixture: Fixture;

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Enquiry Co", "PHP");
    delete process.env.ENQUIRY_ADMIN_EMAILS;
  });

  it("is closed when the allow-list is unset — not open", async () => {
    const owner = await makeUser("OWNER", fixture.company.id, "owner@enquiry.test");
    expect(enquiryAdminEmails()).toEqual([]);
    expect(await canReadEnquiries(owner.id)).toBe(false);
  });

  it("lets a listed address in, whatever its case, and keeps everyone else out", async () => {
    const admin = await makeUser("OWNER", fixture.company.id, "danissa@enquiry.test");
    const other = await makeUser("OWNER", fixture.company.id, "someone@else.test");
    process.env.ENQUIRY_ADMIN_EMAILS = "Danissa@Enquiry.test, spare@enquiry.test";

    expect(await canReadEnquiries(admin.id)).toBe(true);
    // An owner of some other book is still not the practice.
    expect(await canReadEnquiries(other.id)).toBe(false);
    expect(await canReadEnquiries(null)).toBe(false);
  });

  it("keeps a disabled account out even when it is listed", async () => {
    const admin = await makeUser("OWNER", fixture.company.id, "danissa@enquiry.test");
    process.env.ENQUIRY_ADMIN_EMAILS = "danissa@enquiry.test";
    await prisma.user.update({ where: { id: admin.id }, data: { isActive: false } });
    expect(await canReadEnquiries(admin.id)).toBe(false);
  });
});

describe("website enquiries — submitting", () => {
  let fixture: Fixture;

  beforeAll(() => {
    process.env.EMAIL_DRY_RUN = "true";
  });

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Enquiry Co", "PHP");
    delete process.env.ENQUIRY_FROM_COMPANY_ID;
    // The rate-limit windows outlive a reset — the table is keyed by string,
    // not by company — so a fixed address would throttle the next test.
    await prisma.rateLimit.deleteMany();
  });

  const connectMailbox = (address: string, companyId = fixture.company.id) =>
    prisma.emailConnection.create({
      data: { companyId, provider: "GOOGLE", emailAddress: address },
    });

  it("saves the enquiry even when there is no mailbox to send from", async () => {
    const result = await submitEnquiry({ input: input(), ip: "203.0.113.5" });
    // Saved, but the page must not claim a copy was emailed to the visitor.
    expect(result).toMatchObject({ ok: true, acknowledged: false });

    const [saved] = await prisma.websiteEnquiry.findMany();
    expect(saved).toMatchObject({
      name: "Jane Doe",
      email: "jane@acme.test",
      business: "Acme LLC",
      status: "NEW",
    });
    // The lead is safe; the reason nothing was emailed is on the row.
    expect(saved.mailProblem).toContain("No mailbox is connected");
    expect(saved.notifiedEmailLogId).toBeNull();
    expect(await prisma.emailLog.count()).toBe(0);
  });

  it("composes both messages when a mailbox is connected", async () => {
    await connectMailbox(CONTACT_EMAIL);

    const result = await submitEnquiry({ input: input(), ip: "203.0.113.5" });

    const [saved] = await prisma.websiteEnquiry.findMany();
    expect(saved.notifiedEmailLogId).not.toBeNull();
    expect(saved.acknowledgedEmailLogId).not.toBeNull();

    // These tests run under EMAIL_DRY_RUN, which stamps a send SENT and puts
    // nothing on the wire. The log rows are real; the delivery is not, and
    // neither the lead nor the page is allowed to pretend otherwise.
    expect(result).toMatchObject({ ok: true, acknowledged: false });
    expect(saved.mailProblem).toContain("EMAIL_DRY_RUN is on");

    const logs = await prisma.emailLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(logs).toHaveLength(2);
    expect(logs[0].toAddresses).toEqual([CONTACT_EMAIL]);
    expect(logs[0].subject).toContain("Acme LLC");
    // The notification carries the address to answer, because a reply to it
    // would come straight back to the practice's own mailbox.
    expect(logs[0].bodySnapshot).toContain("Reply to jane@acme.test");
    expect(logs[1].toAddresses).toEqual(["jane@acme.test"]);
    expect(logs[1].bodySnapshot).toContain("within one business day");
  });

  it("will not answer a sales enquiry from some other book's mailbox", async () => {
    // A connected mailbox that is not the contact address is not a licence to
    // write to strangers from a client's own address.
    await connectMailbox("books@someclient.test");
    expect(await sendingCompanyId()).toBeNull();

    await submitEnquiry({ input: input(), ip: "203.0.113.5" });
    expect(await prisma.emailLog.count()).toBe(0);
  });

  it("uses the book named in the environment when one is named", async () => {
    const other = await makeCompanyWithChart("Practice Co", "PHP");
    await connectMailbox("anything@practice.test", other.company.id);
    process.env.ENQUIRY_FROM_COMPANY_ID = other.company.id;

    expect(await sendingCompanyId()).toBe(other.company.id);
    await submitEnquiry({ input: input(), ip: "203.0.113.5" });
    expect(await prisma.emailLog.count({ where: { companyId: other.company.id } })).toBe(2);
  });

  it("swallows a bot without storing anything", async () => {
    const result = await submitEnquiry({
      input: input(),
      ip: "203.0.113.5",
      trap: "http://spam.example",
    });
    // Answered as though it worked, so it does not come back and try again.
    expect(result.ok).toBe(true);
    expect(await prisma.websiteEnquiry.count()).toBe(0);
  });

  it("rejects a bad address without storing it", async () => {
    const result = await submitEnquiry({ input: input({ email: "nope" }), ip: "203.0.113.5" });
    expect(result).toMatchObject({ ok: false, problem: { field: "email" } });
    expect(await prisma.websiteEnquiry.count()).toBe(0);
  });

  it("throttles one source and points it at the address instead", async () => {
    const ip = "203.0.113.5";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await submitEnquiry({ input: input(), ip })).ok).toBe(true);
    }
    const sixth = await submitEnquiry({ input: input(), ip });
    expect(sixth.ok).toBe(false);
    expect(sixth.ok === false && sixth.problem.message).toContain(CONTACT_EMAIL);
    expect(await prisma.websiteEnquiry.count()).toBe(5);
  });
});
