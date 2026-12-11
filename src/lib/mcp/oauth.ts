import crypto from "crypto";
import type { McpConnection, PrismaClient, User } from "@prisma/client";
import { prisma as defaultPrisma } from "@/lib/prisma";
import type { McpClient } from "@/lib/mcp/client-metadata";
import {
  MAX_MCP_CONNECTIONS,
  MCP_ACCESS_TOKEN_TTL_SECONDS,
  MCP_AUTH_CODE_TTL_MS,
  MCP_CONNECTION_IDLE_DAYS,
  MCP_REFRESH_REUSE_GRACE_MS,
  MCP_SCOPES,
  OFFLINE_ACCESS_SCOPE,
  SUPPORTED_MCP_SCOPES,
} from "@/lib/mcp/config";

/**
 * OAuth 2.1 for the AI connector (`/api/mcp`): authorization code with PKCE (S256 only), public
 * clients identified by a Client ID Metadata Document (`client-metadata.ts`), refresh tokens
 * that change on every use. Modelled on the phone app's sign-in (`app-devices.ts`):
 *
 * 1. Claude opens `/oauth/authorize?client_id=…&redirect_uri=…&code_challenge=…&state=…`. That
 *    is an ordinary signed-in page, so every way of signing in, the `/mfa` wall and the
 *    inactivity lock apply unchanged.
 * 2. The person allows it, with a recent "confirm it's you"; the page sends Claude a one-time
 *    code at the return address its document lists (`createMcpAuthCode`).
 * 3. Claude posts the code and its verifier to `POST /api/oauth/token` and gets an access token
 *    (an hour) and a refresh token (`exchangeMcpAuthCode`, then `refreshMcpConnection`).
 *
 * Unlike a phone's device token, the access token is short and the refresh token rotates: one
 * client holds them, so refreshes do not race the way an app, its widget and background
 * refresh would. Tokens are 256 random bits stored as SHA-256 hashes.
 */

export const MCP_ACCESS_TOKEN_PREFIX = "ftm_";
export const MCP_REFRESH_TOKEN_PREFIX = "ftmr_";

const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;
/** OAuth `state` is the client's own opaque value; printable ASCII, bounded. */
const STATE_PATTERN = /^[\x20-\x7e]{1,500}$/;
const IDLE_MS = MCP_CONNECTION_IDLE_DAYS * 24 * 60 * 60 * 1000;
const LAST_USED_WRITE_INTERVAL_MS = 10 * 60 * 1000;

function hashSecret(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function randomToken(prefix: string): string {
  return prefix + crypto.randomBytes(32).toString("base64url");
}

function pkceChallengeFor(verifier: string): string {
  return crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
}

function challengeMatches(verifier: string, challenge: string): boolean {
  if (!PKCE_VERIFIER.test(verifier)) return false;
  const expected = Buffer.from(pkceChallengeFor(verifier));
  const actual = Buffer.from(challenge);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function isMcpAccessToken(raw: string): boolean {
  return raw.startsWith(MCP_ACCESS_TOKEN_PREFIX) && !raw.startsWith(MCP_REFRESH_TOKEN_PREFIX);
}

type Param = string | string[] | undefined;

function single(value: Param): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** What `/oauth/authorize` was asked, past the checks that need the app's document. */
export type McpAuthorizeParams = {
  codeChallenge: string;
  state: string | null;
  scopes: string[];
};

export type OAuthErrorCode = "invalid_request" | "invalid_scope" | "unsupported_response_type" | "invalid_target";

/**
 * The parts of an authorization request that do not depend on which app is asking. A failure
 * here goes back to the app as `error=…` (once its return address is known to be its own).
 */
export function parseMcpAuthorizeParams(
  params: Record<string, Param>,
  resourceUrl: string,
): { ok: true; params: McpAuthorizeParams } | { ok: false; error: OAuthErrorCode; description: string } {
  if (single(params.response_type) !== "code") {
    return { ok: false, error: "unsupported_response_type", description: "Only response_type=code is supported." };
  }
  const codeChallenge = single(params.code_challenge) ?? "";
  if (single(params.code_challenge_method) !== "S256" || !PKCE_CHALLENGE.test(codeChallenge)) {
    return { ok: false, error: "invalid_request", description: "A PKCE code_challenge with method S256 is required." };
  }
  const rawState = single(params.state);
  if (rawState !== undefined && !STATE_PATTERN.test(rawState)) {
    return { ok: false, error: "invalid_request", description: "The state parameter is not valid." };
  }
  const resource = single(params.resource);
  if (resource !== undefined && resource !== resourceUrl) {
    return { ok: false, error: "invalid_target", description: `Tokens from this server are only for ${resourceUrl}.` };
  }
  const scopes = parseMcpScopes(single(params.scope));
  if (!scopes) {
    return { ok: false, error: "invalid_scope", description: `The scopes offered are ${SUPPORTED_MCP_SCOPES.join(" and ")}.` };
  }
  return { ok: true, params: { codeChallenge, state: rawState ?? null, scopes } };
}

/**
 * The scopes an app asked for. Unnamed means read, and write always comes with read;
 * `offline_access` is accepted and adds nothing (every connection gets a refresh token); anything
 * else is refused rather than dropped, so an app asking for more than exists learns it. What
 * the token gets is the person's choice on the Allow page (`grantedMcpScopes`).
 */
export function parseMcpScopes(raw: string | undefined): string[] | null {
  const asked = (raw ?? "").split(" ").filter(Boolean);
  if (asked.some((scope) => scope !== OFFLINE_ACCESS_SCOPE && !SUPPORTED_MCP_SCOPES.includes(scope))) return null;
  return asked.includes(MCP_SCOPES.write) ? [MCP_SCOPES.read, MCP_SCOPES.write] : [MCP_SCOPES.read];
}

/** Whether an app asked to make changes, so the Allow page offers that already ticked. */
export function mcpScopesIncludeWrite(scopes: readonly string[]): boolean {
  return scopes.includes(MCP_SCOPES.write);
}

/**
 * What a token carries: read, and write only when the person ticked it on the Allow page,
 * whatever the app asked for. Granting more or less than asked is the server's call (RFC 6749
 * 3.3); the token response's `scope` tells the app what it got.
 */
export function grantedMcpScopes(allowChanges: boolean): string[] {
  return allowChanges ? [MCP_SCOPES.read, MCP_SCOPES.write] : [MCP_SCOPES.read];
}

/** The address the app gets back: the code, or an error, with its `state` and this server's `iss` (RFC 9207). */
export function mcpRedirectUrl(
  redirectUri: string,
  result: { code: string } | { error: string; description?: string },
  state: string | null,
  issuer: string,
): string {
  const url = new URL(redirectUri);
  if ("code" in result) {
    url.searchParams.set("code", result.code);
  } else {
    url.searchParams.set("error", result.error);
    if (result.description) url.searchParams.set("error_description", result.description);
  }
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

/** A connection is live until it idles out or a revocation (`User.tokenVersion`) passes it. */
export function isMcpConnectionLive(
  connection: Pick<McpConnection, "createdAt" | "lastUsedAt" | "refreshedAt" | "tokenVersion">,
  user: Pick<User, "tokenVersion">,
  now = Date.now(),
): boolean {
  if (connection.tokenVersion !== user.tokenVersion) return false;
  const lastSeen = Math.max(
    connection.createdAt.getTime(),
    connection.lastUsedAt?.getTime() ?? 0,
    connection.refreshedAt?.getTime() ?? 0,
  );
  return now - lastSeen < IDLE_MS;
}

/** The user's live connections, newest first. Dead rows are cleared on the way. */
export async function listMcpConnections(
  userId: string,
  client: PrismaClient = defaultPrisma,
  now = Date.now(),
): Promise<McpConnection[]> {
  const [connections, user] = await Promise.all([
    client.mcpConnection.findMany({ where: { userId }, orderBy: { createdAt: "desc" } }),
    client.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } }),
  ]);
  if (!user) return [];
  const dead = connections.filter((c) => !isMcpConnectionLive(c, user, now)).map((c) => c.id);
  if (dead.length > 0) await client.mcpConnection.deleteMany({ where: { id: { in: dead } } });
  return connections.filter((c) => !dead.includes(c.id));
}

export function tooManyMcpConnectionsMessage(): string {
  return `This account already has ${MAX_MCP_CONNECTIONS} AI apps connected. Disconnect one under Settings → Security first.`;
}

/**
 * Step 2: a one-time code for the signed-in user. The app and its return address have already
 * been checked against its document. Refused once the account has `MAX_MCP_CONNECTIONS`.
 */
export async function createMcpAuthCode(
  input: { userId: string; client: McpClient; redirectUri: string; params: McpAuthorizeParams },
  client: PrismaClient = defaultPrisma,
  now = Date.now(),
): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  const live = await listMcpConnections(input.userId, client, now);
  if (live.length >= MAX_MCP_CONNECTIONS) return { ok: false, error: tooManyMcpConnectionsMessage() };
  const code = crypto.randomBytes(32).toString("base64url");
  await client.$transaction([
    client.mcpAuthCode.deleteMany({ where: { userId: input.userId, expiresAt: { lt: new Date(now) } } }),
    client.mcpAuthCode.create({
      data: {
        userId: input.userId,
        codeHash: hashSecret(code),
        clientId: input.client.clientId,
        clientHost: input.client.host,
        clientName: input.client.name,
        redirectUri: input.redirectUri,
        codeChallenge: input.params.codeChallenge,
        scopes: input.params.scopes.join(" "),
        expiresAt: new Date(now + MCP_AUTH_CODE_TTL_MS),
      },
    }),
  ]);
  return { ok: true, code };
}

export type McpTokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

export type McpGrantResult =
  | { ok: true; tokens: McpTokenResponse; connection: McpConnection; user: User; replaced?: number }
  | { ok: false; error: "invalid_grant" | "invalid_request" | "access_denied"; description: string; reused?: McpConnection };

const INVALID_CODE = "The sign-in code is invalid or has expired. Connect again from the app.";

function issueTokens(scopes: string, now: number) {
  const access = randomToken(MCP_ACCESS_TOKEN_PREFIX);
  const refresh = randomToken(MCP_REFRESH_TOKEN_PREFIX);
  return {
    access,
    refresh,
    columns: {
      accessTokenHash: hashSecret(access),
      accessTokenExpiresAt: new Date(now + MCP_ACCESS_TOKEN_TTL_SECONDS * 1000),
      refreshTokenHash: hashSecret(refresh),
    },
    response: (): McpTokenResponse => ({
      access_token: access,
      token_type: "Bearer",
      expires_in: MCP_ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refresh,
      scope: scopes,
    }),
  };
}

/**
 * Step 3: the code, with the verifier only the app that started the sign-in knows, for tokens.
 * A code works once: it is deleted whether or not the rest matches. The app and return
 * address must be the ones the code was made for.
 *
 * Connecting claude.ai again replaces its earlier connection for this account (same app, same
 * fixed return address), so a reconnect does not leave a dead row in Settings. Claude Code's
 * return address changes port every time, so each of its sign-ins is its own connection.
 */
export async function exchangeMcpAuthCode(
  input: { code: string; codeVerifier: string; clientId: string; redirectUri: string },
  client: PrismaClient = defaultPrisma,
  now = Date.now(),
): Promise<McpGrantResult> {
  if (!input.code || !input.codeVerifier) return { ok: false, error: "invalid_request", description: "Send the code and code_verifier." };
  const row = await client.mcpAuthCode.findUnique({ where: { codeHash: hashSecret(input.code) }, include: { user: true } });
  if (!row) return { ok: false, error: "invalid_grant", description: INVALID_CODE };
  const claimed = await client.mcpAuthCode.deleteMany({ where: { id: row.id } });
  if (claimed.count !== 1) return { ok: false, error: "invalid_grant", description: INVALID_CODE };
  if (row.expiresAt.getTime() <= now) return { ok: false, error: "invalid_grant", description: INVALID_CODE };
  if (row.clientId !== input.clientId || row.redirectUri !== input.redirectUri) {
    return { ok: false, error: "invalid_grant", description: INVALID_CODE };
  }
  if (!challengeMatches(input.codeVerifier, row.codeChallenge)) return { ok: false, error: "invalid_grant", description: INVALID_CODE };
  if (row.user.disabledAt) return { ok: false, error: "access_denied", description: "This account has been suspended." };

  const tokens = issueTokens(row.scopes, now);
  const replaced = isLoopback(row.redirectUri)
    ? { count: 0 }
    : await client.mcpConnection.deleteMany({
        where: { userId: row.userId, clientId: row.clientId, redirectUri: row.redirectUri },
      });
  const connection = await client.mcpConnection.create({
    data: {
      userId: row.userId,
      clientId: row.clientId,
      clientHost: row.clientHost,
      clientName: row.clientName,
      redirectUri: row.redirectUri,
      scopes: row.scopes,
      ...tokens.columns,
      tokenVersion: row.user.tokenVersion,
      lastUsedAt: new Date(now),
    },
  });
  return { ok: true, tokens: tokens.response(), connection, user: row.user, replaced: replaced.count };
}

function isLoopback(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

const INVALID_REFRESH = "This connection has ended. Connect again from the app.";

/**
 * A refresh token for new tokens; the refresh token itself is replaced. Presenting the one it
 * replaced is a race within `MCP_REFRESH_REUSE_GRACE_MS` (refused, nothing else) and a copied
 * token after it: the connection ends, and the result carries it in `reused` for the audit log.
 */
export async function refreshMcpConnection(
  input: { refreshToken: string; clientId: string },
  client: PrismaClient = defaultPrisma,
  now = Date.now(),
): Promise<McpGrantResult> {
  if (!input.refreshToken) return { ok: false, error: "invalid_request", description: "Send the refresh_token." };
  const hash = hashSecret(input.refreshToken);
  const current = await client.mcpConnection.findUnique({ where: { refreshTokenHash: hash }, include: { user: true } });
  if (!current) {
    const replacedBy = await client.mcpConnection.findUnique({ where: { previousRefreshTokenHash: hash } });
    if (!replacedBy) return { ok: false, error: "invalid_grant", description: INVALID_REFRESH };
    const rotatedAt = replacedBy.refreshedAt?.getTime() ?? 0;
    if (now - rotatedAt <= MCP_REFRESH_REUSE_GRACE_MS) {
      return { ok: false, error: "invalid_grant", description: "This refresh token was just replaced." };
    }
    await client.mcpConnection.deleteMany({ where: { id: replacedBy.id } });
    return { ok: false, error: "invalid_grant", description: INVALID_REFRESH, reused: replacedBy };
  }
  const { user, ...connection } = current;
  if (connection.clientId !== input.clientId) return { ok: false, error: "invalid_grant", description: INVALID_REFRESH };
  if (user.disabledAt || !isMcpConnectionLive(connection, user, now)) {
    await client.mcpConnection.deleteMany({ where: { id: connection.id } });
    return { ok: false, error: "invalid_grant", description: INVALID_REFRESH };
  }

  const tokens = issueTokens(connection.scopes, now);
  // Conditional on the token presented, so of two refreshes racing only one rotates.
  const rotated = await client.mcpConnection.updateMany({
    where: { id: connection.id, refreshTokenHash: hash },
    data: { ...tokens.columns, previousRefreshTokenHash: hash, refreshedAt: new Date(now) },
  });
  if (rotated.count !== 1) return { ok: false, error: "invalid_grant", description: "This refresh token was just replaced." };
  return { ok: true, tokens: tokens.response(), connection: { ...connection, refreshedAt: new Date(now) }, user };
}

export type McpTokenAuth =
  | { status: "ok"; user: User; connection: McpConnection; scopes: string[] }
  | { status: "unauthorized" };

/**
 * Checks an `ftm_` access token on a request to `/api/mcp`: unexpired, its connection live, its
 * user not suspended. Personal access tokens and phone tokens are not accepted here, and these
 * are not accepted on `/api/v1` (`authenticateApiToken` knows neither prefix).
 */
export async function authenticateMcpAccessToken(
  raw: string,
  client: PrismaClient = defaultPrisma,
  now = Date.now(),
): Promise<McpTokenAuth> {
  if (!isMcpAccessToken(raw)) return { status: "unauthorized" };
  const record = await client.mcpConnection.findUnique({ where: { accessTokenHash: hashSecret(raw) }, include: { user: true } });
  if (!record) return { status: "unauthorized" };
  const { user, ...connection } = record;
  if (!connection.accessTokenExpiresAt || connection.accessTokenExpiresAt.getTime() <= now) return { status: "unauthorized" };
  if (user.disabledAt) return { status: "unauthorized" };
  if (!isMcpConnectionLive(connection, user, now)) {
    await client.mcpConnection.deleteMany({ where: { id: connection.id } }).catch(() => {});
    return { status: "unauthorized" };
  }
  const lastSeen = connection.lastUsedAt?.getTime() ?? 0;
  if (now - lastSeen > LAST_USED_WRITE_INTERVAL_MS) {
    // Best-effort, as for every other token: must never block or fail the request.
    void client.mcpConnection.update({ where: { id: connection.id }, data: { lastUsedAt: new Date(now) } }).catch(() => {});
  }
  return { status: "ok", user, connection, scopes: connection.scopes.split(" ").filter(Boolean) };
}

/** Settings → Security: ends one connection. Scoped to its owner. */
export async function disconnectMcpConnection(
  input: { userId: string; connectionId: string },
  client: PrismaClient = defaultPrisma,
): Promise<McpConnection | null> {
  const connection = await client.mcpConnection.findFirst({ where: { id: input.connectionId, userId: input.userId } });
  if (!connection) return null;
  await client.mcpConnection.deleteMany({ where: { id: connection.id } });
  return connection;
}

/** The admin switch going off ends every connection and pending code, so turning it on again revives none. */
export async function endAllMcpConnections(client: PrismaClient = defaultPrisma): Promise<number> {
  const [connections] = await client.$transaction([client.mcpConnection.deleteMany({}), client.mcpAuthCode.deleteMany({})]);
  return connections.count;
}
