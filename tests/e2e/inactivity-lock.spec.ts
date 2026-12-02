import { expect, test } from "@playwright/test";
import { prisma } from "../../src/lib/prisma";
import { expectDashboardHome } from "./expect-dashboard-home";
import { hashTestPassword, signInWithPassword, TEST_PASSWORD, uniqueStamp } from "./helpers";

/**
 * The inactivity lock end to end: set it in Settings → Security, then the page warns with a
 * countdown, "Stay signed in" answers it, and once the time runs out the browser is really signed
 * out (the server refuses it) behind a blurred page where signing in again carries on in place.
 *
 * The page's clock is fast-forwarded rather than waited out. Before it warns or signs out, the
 * page asks the server how long the login has been idle, and the server's clock is not faked, so
 * that one answer is aged to match; the sign-out and the sign-in are the real ones.
 */
test("an idle page warns, then signs out behind a blurred sign-in that carries on in place", async ({ page }) => {
  const email = `e2e-idle-${uniqueStamp()}@example.com`;
  await prisma.user.create({
    data: {
      email,
      passwordHash: await hashTestPassword(),
      displayName: "E2E Idle User",
      countryCode: "CA",
      timezone: "America/Toronto",
      role: "USER",
    },
  });

  await page.clock.install();
  await signInWithPassword(page, email);
  await expectDashboardHome(page);
  await page.goto("/settings/security");

  const settings = page.getByTestId("inactivity-lock-settings");
  await settings.getByLabel("Sign me out when I'm inactive").check();
  await settings.getByLabel("Minutes without activity").fill("1");
  await settings.getByLabel("Ask “Are you still here?”").selectOption({ label: "30 seconds before" });
  // The page arms the lock as soon as it hears the setting changed; its first report says so.
  const armed = page.waitForRequest((r) => r.url().endsWith("/api/session/activity") && r.method() === "POST");
  await settings.getByRole("button", { name: "Save inactivity lock" }).click();
  await expect(settings.getByRole("status")).toHaveText("Saved. You'll be signed out after 1 minute without activity.");
  await armed;

  await page.route("**/api/session/activity", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.status() !== 200) return route.fulfill({ response });
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, idleMs: 10 * 60_000 } });
  });

  // 30 seconds without input: the warning, with a countdown.
  await page.clock.fastForward("00:31");
  await page.clock.resume();
  const warning = page.getByRole("alertdialog", { name: "Are you still here?" });
  await expect(warning).toBeVisible();
  await expect(warning.getByLabel("Time left")).toHaveText(/^0:\d\d$/);
  await warning.getByRole("button", { name: "Stay signed in" }).click();
  await expect(warning).toBeHidden();

  // A full minute: signed out, on the server too, with the page blurred and out of reach.
  await page.clock.fastForward("01:01");
  await page.clock.resume();
  const lock = page.getByTestId("inactivity-lock");
  await expect(lock.getByRole("heading", { name: "Signed out for inactivity" })).toBeVisible();
  // The page behind is blurred and out of reach: no focus, no clicks.
  expect(
    await page.evaluate(() => {
      const covered = document.querySelector("main")?.closest("[inert]");
      return covered ? getComputedStyle(covered).filter : null;
    }),
  ).toMatch(/blur/);
  await expect(lock.getByPlaceholder("Email")).toHaveValue(email);
  await expect
    .poll(async () => (await page.request.get("/api/session/activity", { maxRedirects: 0 })).status())
    .not.toBe(200);

  await page.unroute("**/api/session/activity");
  await lock.getByPlaceholder("Password").fill(TEST_PASSWORD);
  await lock.getByRole("button", { name: "Login", exact: true }).click();
  await expect(lock).toBeHidden();
  await expect(page).toHaveURL(/\/settings\/security$/);
  expect((await page.request.get("/api/session/activity", { maxRedirects: 0 })).status()).toBe(200);
});
