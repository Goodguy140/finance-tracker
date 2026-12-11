import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { copyMigratedDatabase } from "@/test-support/migrated-db";
import { KNOWN_MCP_CLIENTS } from "./client-metadata";

/**
 * The AI connector's OAuth against a real SQLite database built from the migrations: the code
 * handed to Claude, its exchange for tokens, the access token, rotating refresh, and every way
 * a connection ends.
 */

const dir = mkdtempSync(join(tmpdir(), "mcp-oauth-"));
const url = `file:${join(dir, "mcp-oauth.db")}`;
let db: PrismaClient;
let lib: typeof import("./oauth");
let authenticateApiToken: typeof import("@/lib/api-token").authenticateApiToken;

beforeAll(async () => {
  copyMigratedDatabase(url);
  process.env.DATABASE_URL = url;
  ({ prisma: db } = await import("@/lib/prisma"));
  lib = await import("./oauth");
  ({ authenticateApiToken } = await import("@/lib/api-token"));
});

afterAll(async () => {
  await db?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

const CLAUDE = KNOWN_MCP_CLIENTS["https://claude.ai/oauth/mcp-oauth-client-metadata"];
const CLAUDE_CODE = KNOWN_MCP_CLIENTS["https://claude.ai/oauth/claude-code-client-metadata"];
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const RESOURCE = "https://money.example.com/api/mcp";
const VERIFIER = "v".repeat(30) + "-._~" + "Q7".repeat(10);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
let seq = 0;
let userId: string;

function challenge(verifier = VERIFIER) {
  return crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
}

beforeEach(async () => {
  seq += 1;
  userId = (await db.user.create({ data: { email: `claude${seq}@example.test`, displayName: "Claude user" } })).id;
});

function params(overrides: Record<string, string | undefined> = {}) {
  const parsed = lib.parseMcpAuthorizeParams(
    { response_type: "code", code_challenge: challenge(), code_challenge_method: "S256", state: "st 1", ...overrides },
    RESOURCE,
  );
  if (!parsed.ok) throw new Error(parsed.description);
  return parsed.params;
}

async function connect(opts: { client?: typeof CLAUDE; redirectUri?: string; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const client = opts.client ?? CLAUDE;
  const redirectUri = opts.redirectUri ?? CALLBACK;
  const created = await lib.createMcpAuthCode({ userId, client, redirectUri, params: params() }, db, now);
  if (!created.ok) throw new Error(created.error);
  const exchanged = await lib.exchangeMcpAuthCode(
    { code: created.code, codeVerifier: VERIFIER, clientId: client.clientId, redirectUri },
    db,
    now,
  );
  if (!exchanged.ok) throw new Error(exchanged.description);
  return exchanged;
}

describe("authorization request", () => {
  it("asks for PKCE with S256, a code response and this server as the audience", () => {
    const base = { response_type: "code", code_challenge: challenge(), code_challenge_method: "S256" };
    expect(lib.parseMcpAuthorizeParams(base, RESOURCE)).toMatchObject({ ok: true, params: { state: null, scopes: ["finance:read"] } });
    expect(lib.parseMcpAuthorizeParams({ ...base, response_type: "token" }, RESOURCE)).toMatchObject({ error: "unsupported_response_type" });
    expect(lib.parseMcpAuthorizeParams({ ...base, code_challenge_method: "plain" }, RESOURCE)).toMatchObject({ error: "invalid_request" });
    expect(lib.parseMcpAuthorizeParams({ ...base, code_challenge_method: undefined }, RESOURCE)).toMatchObject({ error: "invalid_request" });
    expect(lib.parseMcpAuthorizeParams({ ...base, resource: "https://other.example/api/mcp" }, RESOURCE)).toMatchObject({
      error: "invalid_target",
    });
    expect(lib.parseMcpAuthorizeParams({ ...base, resource: RESOURCE }, RESOURCE).ok).toBe(true);
  });

  it("reads read and write requests, write always with read, and refuses any scope that doesn't exist", () => {
    expect(lib.parseMcpScopes(undefined)).toEqual(["finance:read"]);
    expect(lib.parseMcpScopes("finance:read offline_access")).toEqual(["finance:read"]);
    expect(lib.parseMcpScopes("offline_access")).toEqual(["finance:read"]);
    expect(lib.parseMcpScopes("finance:write")).toEqual(["finance:read", "finance:write"]);
    expect(lib.parseMcpScopes("finance:read finance:admin")).toBeNull();
  });

  it("grants changes only when the person ticked them, whatever the app asked", () => {
    expect(lib.grantedMcpScopes(false)).toEqual(["finance:read"]);
    expect(lib.grantedMcpScopes(true)).toEqual(["finance:read", "finance:write"]);
    expect(lib.mcpScopesIncludeWrite(lib.parseMcpScopes("finance:read")!)).toBe(false);
    expect(lib.mcpScopesIncludeWrite(lib.parseMcpScopes("finance:write")!)).toBe(true);
  });

  it("hands the code back with the app's state and this server as the issuer", () => {
    const back = new URL(lib.mcpRedirectUrl(CALLBACK, { code: "c0de" }, "st 1", "https://money.example.com"));
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(Object.fromEntries(back.searchParams)).toEqual({ code: "c0de", state: "st 1", iss: "https://money.example.com" });
  });
});

describe("code exchange", () => {
  it("gives an hour's access token and a refresh token, both stored only as hashes", async () => {
    const { tokens, connection } = await connect();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "finance:read" });
    expect(tokens.access_token.startsWith("ftm_")).toBe(true);
    expect(tokens.refresh_token.startsWith("ftmr_")).toBe(true);
    const row = await db.mcpConnection.findUniqueOrThrow({ where: { id: connection.id } });
    expect(JSON.stringify(row)).not.toContain(tokens.access_token);
    expect(JSON.stringify(row)).not.toContain(tokens.refresh_token);
    expect(row).toMatchObject({ clientHost: "claude.ai", clientName: "Claude", redirectUri: CALLBACK });
  });

  it("works once, and only with the right verifier, app and return address", async () => {
    const make = async () => {
      const created = await lib.createMcpAuthCode({ userId, client: CLAUDE, redirectUri: CALLBACK, params: params() }, db);
      if (!created.ok) throw new Error(created.error);
      return created.code;
    };
    const good = { codeVerifier: VERIFIER, clientId: CLAUDE.clientId, redirectUri: CALLBACK };

    const wrongVerifier = await make();
    expect(await lib.exchangeMcpAuthCode({ ...good, code: wrongVerifier, codeVerifier: "x".repeat(43) }, db)).toMatchObject({
      ok: false,
      error: "invalid_grant",
    });
    // The failed try used the code up.
    expect(await lib.exchangeMcpAuthCode({ ...good, code: wrongVerifier }, db)).toMatchObject({ ok: false });

    expect(await lib.exchangeMcpAuthCode({ ...good, code: await make(), clientId: CLAUDE_CODE.clientId }, db)).toMatchObject({ ok: false });
    expect(await lib.exchangeMcpAuthCode({ ...good, code: await make(), redirectUri: `${CALLBACK}x` }, db)).toMatchObject({ ok: false });

    const code = await make();
    expect(await lib.exchangeMcpAuthCode({ ...good, code }, db)).toMatchObject({ ok: true });
    expect(await lib.exchangeMcpAuthCode({ ...good, code }, db)).toMatchObject({ ok: false, error: "invalid_grant" });
  });

  it("expires after a minute", async () => {
    const now = Date.now();
    const created = await lib.createMcpAuthCode({ userId, client: CLAUDE, redirectUri: CALLBACK, params: params() }, db, now);
    if (!created.ok) throw new Error(created.error);
    const late = await lib.exchangeMcpAuthCode(
      { code: created.code, codeVerifier: VERIFIER, clientId: CLAUDE.clientId, redirectUri: CALLBACK },
      db,
      now + MINUTE + 1,
    );
    expect(late).toMatchObject({ ok: false, error: "invalid_grant" });
  });

  it("refuses a suspended account", async () => {
    const created = await lib.createMcpAuthCode({ userId, client: CLAUDE, redirectUri: CALLBACK, params: params() }, db);
    if (!created.ok) throw new Error(created.error);
    await db.user.update({ where: { id: userId }, data: { disabledAt: new Date() } });
    const result = await lib.exchangeMcpAuthCode(
      { code: created.code, codeVerifier: VERIFIER, clientId: CLAUDE.clientId, redirectUri: CALLBACK },
      db,
    );
    expect(result).toMatchObject({ ok: false, error: "access_denied" });
  });

  it("replaces claude.ai's earlier connection on reconnect, but keeps each Claude Code sign-in", async () => {
    const first = await connect();
    const second = await connect();
    expect(second.replaced).toBe(1);
    expect((await lib.listMcpConnections(userId, db)).map((c) => c.id)).toEqual([second.connection.id]);
    expect(first.connection.id).not.toBe(second.connection.id);

    await connect({ client: CLAUDE_CODE, redirectUri: "http://localhost:3118/callback" });
    await connect({ client: CLAUDE_CODE, redirectUri: "http://localhost:4000/callback" });
    expect(await lib.listMcpConnections(userId, db)).toHaveLength(3);
  });

  it("stops handing out codes once ten apps are connected", async () => {
    for (let i = 0; i < 10; i += 1) await connect({ client: CLAUDE_CODE, redirectUri: `http://127.0.0.1:${4000 + i}/callback` });
    const refused = await lib.createMcpAuthCode({ userId, client: CLAUDE, redirectUri: CALLBACK, params: params() }, db);
    expect(refused).toMatchObject({ ok: false });
  });
});

describe("access token", () => {
  it("lets the connection's owner in for an hour", async () => {
    const now = Date.now();
    const { tokens, connection } = await connect({ now });
    const auth = await lib.authenticateMcpAccessToken(tokens.access_token, db, now + 59 * MINUTE);
    expect(auth).toMatchObject({ status: "ok", user: { id: userId }, connection: { id: connection.id }, scopes: ["finance:read"] });
    expect(await lib.authenticateMcpAccessToken(tokens.access_token, db, now + 61 * MINUTE)).toEqual({ status: "unauthorized" });
  });

  it("is not a key to /api/v1, and a refresh token is not an access token", async () => {
    const { tokens } = await connect();
    const request = new Request("https://money.example.com/api/v1/budgets", {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(await authenticateApiToken(request, "budgets:read", db)).toEqual({ status: "unauthorized" });
    expect(await lib.authenticateMcpAccessToken(tokens.refresh_token, db)).toEqual({ status: "unauthorized" });
  });

  it("ends on sign out everywhere, suspension and disconnect", async () => {
    const first = await connect();
    await db.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
    expect(await lib.authenticateMcpAccessToken(first.tokens.access_token, db)).toEqual({ status: "unauthorized" });
    expect(await db.mcpConnection.count({ where: { id: first.connection.id } })).toBe(0);

    const second = await connect();
    await db.user.update({ where: { id: userId }, data: { disabledAt: new Date() } });
    expect(await lib.authenticateMcpAccessToken(second.tokens.access_token, db)).toEqual({ status: "unauthorized" });
    await db.user.update({ where: { id: userId }, data: { disabledAt: null } });

    expect(await lib.disconnectMcpConnection({ userId: "someone-else", connectionId: second.connection.id }, db)).toBeNull();
    expect(await lib.disconnectMcpConnection({ userId, connectionId: second.connection.id }, db)).toMatchObject({ id: second.connection.id });
    expect(await lib.authenticateMcpAccessToken(second.tokens.access_token, db)).toEqual({ status: "unauthorized" });
  });

  it("ends after 30 days without use", async () => {
    const now = Date.now();
    await connect({ now });
    expect(await lib.listMcpConnections(userId, db, now + 29 * DAY)).toHaveLength(1);
    expect(await lib.listMcpConnections(userId, db, now + 31 * DAY)).toHaveLength(0);
  });
});

describe("refresh", () => {
  it("replaces both tokens, and the old access token stops working", async () => {
    const { tokens } = await connect();
    const refreshed = await lib.refreshMcpConnection({ refreshToken: tokens.refresh_token, clientId: CLAUDE.clientId }, db);
    if (!refreshed.ok) throw new Error(refreshed.description);
    expect(refreshed.tokens.refresh_token).not.toBe(tokens.refresh_token);
    expect(await lib.authenticateMcpAccessToken(tokens.access_token, db)).toEqual({ status: "unauthorized" });
    expect(await lib.authenticateMcpAccessToken(refreshed.tokens.access_token, db)).toMatchObject({ status: "ok" });
  });

  it("refuses another app's refresh", async () => {
    const { tokens } = await connect();
    expect(await lib.refreshMcpConnection({ refreshToken: tokens.refresh_token, clientId: CLAUDE_CODE.clientId }, db)).toMatchObject({
      ok: false,
      error: "invalid_grant",
    });
  });

  it("treats the replaced token as a race for a minute, then as a copy that ends the connection", async () => {
    const now = Date.now();
    const { tokens, connection } = await connect({ now });
    const refreshed = await lib.refreshMcpConnection({ refreshToken: tokens.refresh_token, clientId: CLAUDE.clientId }, db, now);
    if (!refreshed.ok) throw new Error(refreshed.description);

    const race = await lib.refreshMcpConnection({ refreshToken: tokens.refresh_token, clientId: CLAUDE.clientId }, db, now + 30_000);
    expect(race).toMatchObject({ ok: false, error: "invalid_grant" });
    expect(!race.ok && race.reused).toBeUndefined();
    expect(await lib.authenticateMcpAccessToken(refreshed.tokens.access_token, db, now + 30_000)).toMatchObject({ status: "ok" });

    const copied = await lib.refreshMcpConnection({ refreshToken: tokens.refresh_token, clientId: CLAUDE.clientId }, db, now + 2 * MINUTE);
    expect(copied).toMatchObject({ ok: false, error: "invalid_grant", reused: { id: connection.id } });
    expect(await lib.authenticateMcpAccessToken(refreshed.tokens.access_token, db, now + 2 * MINUTE)).toEqual({ status: "unauthorized" });
  });

  it("refuses a connection that has idled out or outlived a revocation", async () => {
    const now = Date.now();
    const idle = await connect({ now });
    expect(
      await lib.refreshMcpConnection({ refreshToken: idle.tokens.refresh_token, clientId: CLAUDE.clientId }, db, now + 31 * DAY),
    ).toMatchObject({ ok: false });
    const revoked = await connect();
    await db.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
    expect(await lib.refreshMcpConnection({ refreshToken: revoked.tokens.refresh_token, clientId: CLAUDE.clientId }, db)).toMatchObject({
      ok: false,
    });
  });
});

describe("turning AI apps off", () => {
  it("ends every connection and pending code", async () => {
    const { tokens } = await connect();
    await lib.createMcpAuthCode({ userId, client: CLAUDE, redirectUri: CALLBACK, params: params() }, db);
    expect(await lib.endAllMcpConnections(db)).toBeGreaterThan(0);
    expect(await db.mcpAuthCode.count()).toBe(0);
    expect(await lib.authenticateMcpAccessToken(tokens.access_token, db)).toEqual({ status: "unauthorized" });
  });
});
