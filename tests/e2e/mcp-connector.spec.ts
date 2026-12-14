import { createHash, randomBytes } from "crypto";
import { expect, test } from "@playwright/test";
import { ensureDefaultDataForUser } from "../../src/lib/defaults";
import { prisma } from "../../src/lib/prisma";
import { encryptSecret } from "../../src/lib/security";
import { hashTestPassword, TEST_PASSWORD, uniqueStamp } from "./helpers";

const CLAUDE_CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

/**
 * Claude connecting, played by the browser and the request fixture: the person allows Claude
 * on /oauth/authorize and ticks "Also let it make changes", Claude trades the code for tokens,
 * reads and adds an entry at /api/mcp, the entry waits in Needs review, Settings → Security
 * stops and allows its changes, and the connection ends when the person disconnects it there.
 * Its AI activity page then still shows what it did: the add, with a link to the entry, and
 * the reads folded around it.
 *
 * `ops.mcpConnectors` is a global row: upserted to on, never deleted or turned off, so no
 * other spec can see it flip. The off state is covered by unit tests.
 */
test("Claude connects through the Allow page, reads and adds with its token, and is disconnected from Settings", async ({ page, request, baseURL }) => {
  await prisma.serverSetting.upsert({
    where: { key: "ops.mcpConnectors" },
    create: { key: "ops.mcpConnectors", encryptedValue: encryptSecret("true") },
    update: { encryptedValue: encryptSecret("true") },
  });
  const email = `e2e-mcp-${uniqueStamp()}@example.com`;
  const user = await prisma.user.create({
    data: { email, displayName: "E2E MCP", passwordHash: await hashTestPassword(), countryCode: "CA", timezone: "America/Toronto" },
  });
  await ensureDefaultDataForUser(user);

  const verifier = randomBytes(32).toString("base64url");
  const resource = `${baseURL}/api/mcp`;
  const query = new URLSearchParams({
    response_type: "code",
    client_id: CLAUDE_CLIENT_ID,
    redirect_uri: CLAUDE_CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "e2e-state",
    scope: "finance:read",
    resource,
  });

  // Claude's callback is not reachable from the test; stand in for it and keep the address.
  let returnedTo: URL | null = null;
  await page.route("https://claude.ai/**", async (route) => {
    returnedTo = new URL(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/plain", body: "Claude" });
  });

  // Signed out, so the proxy sends it to /login, which must bring it back.
  await page.goto(`/oauth/authorize?${query}`);
  await expect(page).toHaveURL(/\/login\?next=/);
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connect an AI app" })).toBeVisible();
  await expect(page.getByText("Returns you to")).toContainText("claude.ai");

  // Claude asked to read only; the person allows changes too. Just signed in, so "confirm
  // it's you" is already satisfied.
  await page.getByRole("checkbox", { name: /Also let it make changes/ }).check();
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => returnedTo?.origin ?? null).toBe("https://claude.ai");
  const back = returnedTo as unknown as URL;
  expect(back.pathname).toBe("/api/mcp/auth_callback");
  expect(back.searchParams.get("state")).toBe("e2e-state");
  expect(back.searchParams.get("iss")).toBe(baseURL);

  const form = {
    grant_type: "authorization_code",
    code: back.searchParams.get("code") ?? "",
    code_verifier: verifier,
    client_id: CLAUDE_CLIENT_ID,
    redirect_uri: CLAUDE_CALLBACK,
    resource,
  };
  const exchanged = await request.post("/api/oauth/token", { form });
  expect(exchanged.status()).toBe(200);
  const tokens = await exchanged.json();
  expect(tokens).toMatchObject({ token_type: "Bearer", scope: "finance:read finance:write" });
  expect((await request.post("/api/oauth/token", { form })).status()).toBe(400);

  const call = (token: string, name = "list_accounts_and_categories", args: Record<string, unknown> = {}) =>
    request.post("/api/mcp", {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
  const answered = await call(tokens.access_token);
  expect(answered.status()).toBe(200);
  const listed = JSON.parse((await answered.json()).result.content[0].text);
  expect(listed.homeCurrency).toBe("CAD");
  expect(listed.accounts.length).toBeGreaterThan(0);

  const title = `Lunch from Claude ${uniqueStamp()}`;
  const added = await call(tokens.access_token, "add_transaction", { type: "expense", amountCents: 1250, title });
  expect(added.status()).toBe(200);
  expect((await added.json()).result.isError).toBeUndefined();
  const saved = await prisma.transaction.findFirstOrThrow({ where: { userId: user.id, title } });
  expect(saved).toMatchObject({ amountCents: 1250, needsReview: true });

  await page.goto("/settings/security");
  const card = page.getByRole("region", { name: "Connected AI apps" });
  await expect(card.getByText("Claude", { exact: false }).first()).toBeVisible();

  // Stop changes: the same access token can only read from its next call, and the write tool
  // sends Claude back to the Allow page. Allow changes again: just signed in, so no prompt.
  await card.getByRole("button", { name: /^Stop changes from / }).click();
  await expect(card.getByRole("button", { name: /^Allow changes from / })).toBeVisible();
  expect((await call(tokens.access_token, "add_transaction", { type: "expense", amountCents: 100, title: `${title} 2` })).status()).toBe(403);
  expect((await call(tokens.access_token)).status()).toBe(200);
  await card.getByRole("button", { name: /^Allow changes from / }).click();
  await expect(card.getByRole("button", { name: /^Stop changes from / })).toBeVisible();

  await card.getByRole("button", { name: /^Disconnect / }).click();
  await expect(card.getByText(/No AI apps are connected/)).toBeVisible();
  expect((await call(tokens.access_token)).status()).toBe(401);

  // Cut off, what it did stays: newest first, a read, the add, a read. The 403 above was the
  // connector's own scope challenge, before any tool ran, so it is not listed.
  await card.getByRole("link", { name: "See what AI apps did" }).click();
  const activity = page.getByRole("region", { name: "AI activity" });
  await expect(activity.getByRole("link", { name: "Claude (claude.ai) · disconnected" })).toBeVisible();
  const change = activity.getByTestId("ai-activity-change");
  await expect(change).toHaveCount(1);
  await expect(change).toContainText("Add an entry");
  await expect(change.getByRole("link", { name: `${title} (entry)` })).toHaveAttribute("href", `/search?q=${encodeURIComponent(title)}`);
  await expect(activity.getByTestId("ai-activity-reads")).toHaveCount(2);
  await expect(change.getByText("What it sent")).toBeHidden();
  await change.getByText("Add an entry").click();
  await expect(change.getByText("What it sent")).toBeVisible();
  await expect(change.getByText("Amount", { exact: true })).toBeVisible();

  await activity.getByRole("link", { name: "Changes only" }).click();
  await expect(page).toHaveURL(/changes=1/);
  await expect(activity.getByTestId("ai-activity-reads")).toHaveCount(0);
  await expect(activity.getByTestId("ai-activity-change")).toHaveCount(1);
});
