import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient, User } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerIosPasskey } from "@/test-support/ios-passkey";
import { copyMigratedDatabase } from "@/test-support/migrated-db";
import { totpCode } from "@/lib/totp";

/**
 * The phone app's AI apps screen against a real database, real passkey checks and real
 * authenticator codes: taking access away asks nothing, giving it needs this account's Face ID or
 * code, and every change shows at the connector itself (`/api/mcp`'s own token checks).
 */

const RP_ID = "money.example.com";
process.env.NEXTAUTH_URL = `https://${RP_ID}`;

const dir = mkdtempSync(join(tmpdir(), "app-ai-"));
const url = `file:${join(dir, "app-ai.db")}`;
let db: PrismaClient;
let lib: typeof import("./ai-connections");
let oauth: typeof import("@/lib/mcp/oauth");
let webauthn: typeof import("@/lib/webauthn");
let totp: typeof import("@/lib/totp-credentials");
let apiToken: typeof import("@/lib/api-token");
let mcpServer: typeof import("@/lib/mcp/server");
let CLAUDE: import("@/lib/mcp/client-metadata").McpClient;

beforeAll(async () => {
  copyMigratedDatabase(url);
  process.env.DATABASE_URL = url;
  ({ prisma: db } = await import("@/lib/prisma"));
  lib = await import("./ai-connections");
  oauth = await import("@/lib/mcp/oauth");
  webauthn = await import("@/lib/webauthn");
  totp = await import("@/lib/totp-credentials");
  apiToken = await import("@/lib/api-token");
  mcpServer = await import("@/lib/mcp/server");
  CLAUDE = (await import("@/lib/mcp/client-metadata")).KNOWN_MCP_CLIENTS["https://claude.ai/oauth/mcp-oauth-client-metadata"];
});

afterAll(async () => {
  await db?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
let user: User;
beforeEach(async () => {
  seq += 1;
  // Connections are counted and ended server-wide by the admin switch: start each test with none.
  await db.mcpConnection.deleteMany({});
  user = await db.user.create({ data: { email: `ai${seq}@example.test`, displayName: "Sam" } });
});

const deps = () => ({ db });
const VERIFIER = "v".repeat(43);

/** Claude connected through the Allow page, as `forUserId`: the connection and its access token. */
async function connectClaude(forUserId = user.id, allowChanges = false) {
  const created = await oauth.createMcpAuthCode(
    {
      userId: forUserId,
      client: CLAUDE,
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      params: {
        codeChallenge: crypto.createHash("sha256").update(VERIFIER, "ascii").digest("base64url"),
        state: null,
        scopes: oauth.grantedMcpScopes(allowChanges),
      },
    },
    db,
  );
  if (!created.ok) throw new Error(created.error);
  const exchanged = await oauth.exchangeMcpAuthCode(
    { code: created.code, codeVerifier: VERIFIER, clientId: CLAUDE.clientId, redirectUri: "https://claude.ai/api/mcp/auth_callback" },
    db,
  );
  if (!exchanged.ok) throw new Error(exchanged.description);
  return { id: exchanged.connection.id, access: exchanged.tokens.access_token };
}

/** What `/api/mcp` would let this access token do now. */
async function scopesAtConnector(access: string) {
  const auth = await oauth.authenticateMcpAccessToken(access, db);
  return auth.status === "ok" ? auth.scopes : null;
}

/** Face ID in the app: the server's step-up challenge for `forUserId`, signed with `passkey`. */
async function faceId(passkey: Awaited<ReturnType<typeof registerIosPasskey>>, forUserId = user.id) {
  const { challengeId, options } = await webauthn.createAuthenticationOptions("authenticate", forUserId);
  return { challengeId, response: passkey.assert(options.challenge) };
}

async function addAuthenticator(userId = user.id) {
  const enrolledAt = Date.now() - 120_000;
  const { enrollmentId, secret } = await totp.proposeTotpSecret(userId, db);
  expect(await totp.confirmTotpEnrollment(userId, enrollmentId, totpCode(secret, enrolledAt), enrolledAt, db)).toBe("ok");
  return secret;
}

async function setSwitch(on: boolean) {
  await db.serverSetting.deleteMany({ where: { key: "ops.mcpConnectors" } });
  const { setServerSetting } = await import("@/lib/server-settings");
  await setServerSetting("ops.mcpConnectors", on ? "true" : "false", null, db);
  (await import("@/lib/ops-settings")).invalidateOpsSettingsCache();
}

describe("the phone's AI apps screen", () => {
  it("lists this account's connections and Claude Code tokens, and the server switch only to an admin", async () => {
    await setSwitch(true);
    const readOnly = await connectClaude();
    const other = await db.user.create({ data: { email: `other${seq}@example.test`, displayName: "Other" } });
    await connectClaude(other.id);
    for (const [name, scopes] of [["Claude Code", "mcp:read,mcp:write"], ["Dashboard", "budgets:read"]] as const) {
      await db.personalAccessToken.create({ data: { userId: user.id, name, tokenHash: `${name}${seq}`, tokenPrefix: "ft_abc", scopes } });
    }

    const seen = await lib.loadAppAi(db, user);
    expect(seen).toMatchObject({ enabled: true, connectorUrl: `https://${RP_ID}/api/mcp`, admin: null, factors: { passkey: false, code: false } });
    expect(seen.connections).toEqual([expect.objectContaining({ id: readOnly.id, name: "Claude", host: "claude.ai", canChange: false, returnsTo: "claude.ai" })]);
    expect(seen.tokens).toEqual([expect.objectContaining({ name: "Claude Code", canChange: true, otherScopes: [] })]);

    const admin = await db.user.update({ where: { id: user.id }, data: { role: "SERVER_ADMIN" } });
    expect((await lib.loadAppAi(db, admin)).admin).toEqual({ enabled: true, pinned: false, connections: 2 });
  });

  it("stops and allows a connection's changes, the latter only with Face ID from this account", async () => {
    await setSwitch(true);
    const passkey = await registerIosPasskey(db, user.id, RP_ID);
    const claude = await connectClaude(user.id, true);
    expect(await scopesAtConnector(claude.access)).toEqual(["finance:read", "finance:write"]);

    // Taking changes away asks for nothing, and Claude's next call can only read.
    expect(await lib.setAppAiConnectionChanges(deps(), user.id, claude.id, { canChange: false })).toEqual({ ok: true, canChange: false });
    expect(await scopesAtConnector(claude.access)).toEqual(["finance:read"]);

    // Giving them back needs this account's Face ID.
    expect(await lib.setAppAiConnectionChanges(deps(), user.id, claude.id, { canChange: true })).toMatchObject({ ok: false, status: 400 });
    const other = await db.user.create({ data: { email: `other${seq}@example.test`, displayName: "Other" } });
    const othersKey = await registerIosPasskey(db, other.id, RP_ID);
    expect(
      await lib.setAppAiConnectionChanges(deps(), user.id, claude.id, { canChange: true, stepUp: await faceId(othersKey, other.id) }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(await scopesAtConnector(claude.access)).toEqual(["finance:read"]);
    expect(
      await lib.setAppAiConnectionChanges(deps(), user.id, claude.id, { canChange: true, stepUp: await faceId(passkey) }),
    ).toEqual({ ok: true, canChange: true });
    expect(await scopesAtConnector(claude.access)).toEqual(["finance:read", "finance:write"]);
    expect(await db.auditLog.count({ where: { userId: user.id, action: "mcp_access_changed" } })).toBe(2);

    // Someone else's connection is not found, and Disconnect ends this one at once.
    const theirs = await connectClaude(other.id);
    expect(await lib.endAppAiConnection(db, user.id, theirs.id)).toMatchObject({ ok: false, status: 404 });
    expect(await lib.endAppAiConnection(db, user.id, claude.id)).toEqual({ ok: true });
    expect(await scopesAtConnector(claude.access)).toBeNull();
    expect(await scopesAtConnector(theirs.access)).toEqual(["finance:read"]);
  });

  it("makes a Claude Code token only with a fresh code, which then works at the connector until revoked", async () => {
    await setSwitch(true);
    const body = { name: "Laptop", canChange: false, expiresInDays: "30" };
    // An account without a second factor is sent to the website.
    expect(await lib.createAppAiToken(deps(), user.id, body)).toMatchObject({ ok: false, status: 403 });
    const secret = await addAuthenticator();
    expect(await lib.createAppAiToken(deps(), user.id, body)).toMatchObject({ ok: false, status: 400 });
    expect(await lib.createAppAiToken(deps(), user.id, { ...body, code: "000000" })).toMatchObject({ ok: false, status: 401 });
    expect(await db.personalAccessToken.count({ where: { userId: user.id } })).toBe(0);

    const made = await lib.createAppAiToken(deps(), user.id, { ...body, code: totpCode(secret, Date.now()) });
    if (!made.ok) throw new Error(made.error);
    expect(made.command).toBe(`claude mcp add --transport http finance https://${RP_ID}/api/mcp --header "Authorization: Bearer ${made.secret}"`);
    expect(made.enabled).toBe(true);
    const atConnector = await apiToken.authenticatePersonalAccessToken(made.secret, db);
    if (atConnector.status !== "ok") throw new Error("token not accepted");
    expect(mcpServer.mcpScopesForPersonalToken(atConnector.record.scopes)).toEqual(["finance:read"]);

    // Only the tokens the screen lists can be revoked from it.
    const dashboard = await db.personalAccessToken.create({
      data: { userId: user.id, name: "Dashboard", tokenHash: `dash${seq}`, tokenPrefix: "ft_abc", scopes: "budgets:read" },
    });
    expect(await lib.revokeAppAiToken(db, user.id, dashboard.id)).toMatchObject({ ok: false, status: 404 });
    expect(await lib.revokeAppAiToken(db, user.id, made.token.id)).toEqual({ ok: true });
    expect((await apiToken.authenticatePersonalAccessToken(made.secret, db)).status).toBe("unauthorized");
  });

  it("lets only an admin turn AI apps off, with confirm it's you, ending every account's connections", async () => {
    await setSwitch(true);
    const secret = await addAuthenticator();
    const mine = await connectClaude();
    const other = await db.user.create({ data: { email: `other${seq}@example.test`, displayName: "Other" } });
    const theirs = await connectClaude(other.id);

    const off = (code?: string) => ({ enabled: false, ...(code ? { code } : {}) });
    expect(await lib.setAppAiServerSwitch(deps(), user, off(totpCode(secret, Date.now())))).toMatchObject({ ok: false, status: 403 });
    const admin = await db.user.update({ where: { id: user.id }, data: { role: "SERVER_ADMIN" } });
    expect(await lib.setAppAiServerSwitch(deps(), admin, off())).toMatchObject({ ok: false, status: 400 });
    expect(await scopesAtConnector(theirs.access)).toEqual(["finance:read"]);

    expect(await lib.setAppAiServerSwitch(deps(), admin, off(totpCode(secret, Date.now())))).toEqual({ ok: true, enabled: false, ended: 2 });
    expect(await scopesAtConnector(mine.access)).toBeNull();
    expect(await scopesAtConnector(theirs.access)).toBeNull();
    expect((await lib.loadAppAi(db, admin)).admin).toEqual({ enabled: false, pinned: false, connections: 0 });
  });
});
