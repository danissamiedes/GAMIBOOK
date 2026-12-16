import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * The public contact form (SPEC §19).
 *
 * The thing worth driving a browser for is that pressing the button submits
 * rather than handing the visitor off to their mail client. The old form set
 * `window.location` to a `mailto:` URL; if that ever comes back, this fails.
 */
test("the contact form submits on the page instead of opening a mail client", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));

  // If anything tries to hand off to an external handler, catch it here.
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });

  await page.goto("/");

  const stamp = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  await page.locator('input[name="name"]').fill(`E2E Visitor ${stamp}`);
  await page.locator('input[name="email"]').fill(`visitor-${stamp}@example.test`);
  await page.locator('input[name="business"]').fill(`E2E Business ${stamp}`);
  await page.locator('select[name="plan"]').selectOption({ index: 0 });
  await page.locator('textarea[name="message"]').fill("Sent by the end-to-end test.");

  await page.getByRole("button", { name: /request free consultation/i }).click();

  // The page itself confirms it. Nothing was handed to a mail client, and the
  // visitor is not left staring at a half-composed email.
  // Curly apostrophe in the rendered copy, so match on the words.
  await expect(page.getByRole("heading", { name: /Thanks .* we.{0,3}ve got it/i })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByText(/within one business day/i).first()).toBeVisible();

  expect(navigations.filter((url) => url.startsWith("mailto:"))).toEqual([]);
  expect(errors).toEqual([]);
});

/**
 * The enquiries screen is gated on an allow-list in the environment, which the
 * test server does not set. Unset means closed, and closed means a 404 rather
 * than a refusal — a subscriber has no reason to learn the screen exists.
 */
test("the enquiries screen is invisible without the allow-list", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@example.com");

  // Asserted on what renders rather than on the status code: the dev server
  // streams its not-found page with a 200, and the guarantee worth testing is
  // that the leads are not on it.
  await page.goto("/enquiries");
  await expect(page.getByRole("heading", { name: "Website enquiries" })).toHaveCount(0);
  await expect(page.getByText(/could not be found|404/i).first()).toBeVisible({ timeout: 15000 });

  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Website enquiries" })).toHaveCount(0);
});
