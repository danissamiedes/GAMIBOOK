"use server";

import { headers } from "next/headers";
import { submitEnquiry, type EnquiryProblem } from "@/lib/marketing/enquiries";

/**
 * The contact form's submit (SPEC §19).
 *
 * In its own module because the form is a client component — it needs the
 * pending state while this runs — and a client component may import a server
 * action but not define one.
 *
 * Nothing here trusts the form. Every field is re-read and re-checked on the
 * server, and the address is taken from the proxy headers rather than from
 * anything the browser chose to send in the body.
 */

export type EnquiryState =
  | { status: "idle" }
  /** `acknowledged` is whether a copy really reached the visitor's inbox. */
  | { status: "sent"; acknowledged: boolean }
  | { status: "error"; problem: EnquiryProblem };

export async function sendEnquiry(
  _previous: EnquiryState,
  formData: FormData,
): Promise<EnquiryState> {
  const read = (key: string) => String(formData.get(key) ?? "");

  const forwarded = (await headers()).get("x-forwarded-for") ?? "unknown";

  const result = await submitEnquiry({
    input: {
      name: read("name"),
      email: read("email"),
      business: read("business"),
      plan: read("plan"),
      system: read("system"),
      message: read("message"),
    },
    ip: forwarded.split(",")[0]!.trim(),
    trap: read("website"),
  });

  return result.ok
    ? { status: "sent", acknowledged: result.acknowledged }
    : { status: "error", problem: result.problem };
}
