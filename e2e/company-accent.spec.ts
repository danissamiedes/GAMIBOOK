import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/**
 * Which book am I in? (SPEC §3)
 *
 * One login holds several sets of books, and the switcher answers that
 * question only if you stop and read it. The shell wears the company's accent
 * so the answer is already on the screen — and the band across the top is the
 * largest piece of it, which is why this test watches the header's ground
 * rather than a link colour.
 *
 * The failure it exists to catch is two books that look the same: a shared
 * accent, or a header painted a fixed grey again.
 */
test("the header changes colour with the book", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@example.com");
  await page.goto("/dashboard");

  const switcher = page.locator("header select");
  const books = await switcher.locator("option").evaluateAll((options) =>
    options.map((option) => (option as HTMLOptionElement).value),
  );
  expect(books.length).toBeGreaterThan(1);

  const grounds: string[] = [];
  for (const book of books) {
    await switcher.selectOption(book);
    // The switch is a server action and a navigation; wait for the shell to
    // come back before reading what colour it came back in.
    await expect(page.locator("header select")).toHaveValue(book);
    await page.waitForTimeout(600);
    grounds.push(
      await page.locator("header").evaluate((el) => getComputedStyle(el).backgroundColor),
    );
  }

  // Every book its own ground, and none of them the old fixed slate.
  expect(new Set(grounds).size).toBe(books.length);
  expect(grounds).not.toContain("rgb(241, 245, 249)");
});
