import crypto from "crypto";
import type { PrismaClient, User } from "@prisma/client";
import { authenticateAppDevice, isDeviceToken } from "@/lib/app-devices";
import { prisma } from "@/lib/prisma";

/**
 * Personal access tokens for programmatic API access (e.g. the Life Dashboard).
 *
 * Tokens are high-entropy random strings, so we store a fast SHA-256 hash rather
 * than bcrypt (bcrypt's work factor exists to slow brute force of low-entropy
 * passwords; it adds nothing for 256-bit random secrets). The raw value is shown
 * to the user exactly once and never persisted — the same model GitHub uses.
 */

const RAW_PREFIX = "ft_";
/** Characters of the raw token kept for display in token lists ("ft_" + 7). */
const DISPLAY_PREFIX_LEN = 10;

export const API_SCOPES = {
  budgetsRead: "budgets:read",
  transactionsRead: "transactions:read",
  transactionsWrite: "transactions:write",
  /** Accounts and categories: what a script needs to name them in a new transaction. */
  accountsRead: "accounts:read",
  /**
   * Held only by phone app device tokens (`src/lib/app-devices.ts`), never offered for a
   * personal access token (`API_TOKEN_SCOPES` in validation.ts): routes made for the app, such
   * as `GET /api/v1/me`.
   */
  app: "app",
  /**
   * The AI connector, `/api/mcp`, for Claude Code and other clients that send a fixed header
   * rather than signing in on the Allow page: its read tools, and with `mcpWrite` its write
   * tools too (`mcpScopesForPersonalToken` in `src/lib/mcp/server.ts`). No `/api/v1` route
   * takes either.
   */
  mcpRead: "mcp:read",
  mcpWrite: "mcp:write",
} as const;

export type GeneratedToken = { raw: string; hash: string; prefix: string };

export function hashApiToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateApiToken(): GeneratedToken {
  const raw = RAW_PREFIX + crypto.randomBytes(32).toString("base64url");
  return { raw, hash: hashApiToken(raw), prefix: raw.slice(0, DISPLAY_PREFIX_LEN) };
}

/** A personal access token by its shape (`ft_`), not a phone's (`ftd_`) or Claude's (`ftm_`). */
export function isPersonalAccessToken(raw: string): boolean {
  return raw.startsWith(RAW_PREFIX);
}

export function parseBearerToken(authorizationHeader: string | null | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  return match ? match[1].trim() : null;
}

export function parseScopes(scopes: string): string[] {
  return scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
}

export function tokenHasScope(scopes: string, requiredScope: string): boolean {
  if (!requiredScope) return true;
  return parseScopes(scopes).includes(requiredScope);
}

/** Which credential a request came with: a personal access token (`ft_`) or a phone (`ftd_`). */
export type ApiCredential = { kind: "token" | "device"; id: string };

export type ApiTokenAuthResult =
  | { status: "ok"; user: User; token: ApiCredential }
  | { status: "unauthorized" }
  | { status: "forbidden" };

/**
 * Authenticates a route handler request via `Authorization: Bearer <token>`.
 * Returns the owning user on success, or a typed failure the caller maps to 401/403.
 * Never throws on a bad/expired/revoked token.
 */
export async function authenticateApiToken(
  request: Request,
  requiredScope: string,
  client: PrismaClient = prisma,
): Promise<ApiTokenAuthResult> {
  const raw = parseBearerToken(request.headers.get("authorization"));
  if (!raw) return { status: "unauthorized" };

  if (isDeviceToken(raw)) {
    const device = await authenticateAppDevice(raw, client);
    if (device.status !== "ok") return { status: "unauthorized" };
    // A phone holds every scope, `app` included. What it must not do (admin, deleting or
    // restoring data, changing sign-in) has no `/api/v1` route at all.
    return { status: "ok", user: device.user, token: { kind: "device", id: device.device.id } };
  }

  const found = await authenticatePersonalAccessToken(raw, client);
  if (found.status !== "ok") return found;
  const { record } = found;
  if (!tokenHasScope(record.scopes, requiredScope)) return { status: "forbidden" };

  stampPersonalAccessTokenUse(record.id, client);
  return { status: "ok", user: record.user, token: { kind: "token", id: record.id } };
}

export type PersonalAccessTokenRecord = { id: string; name: string; tokenPrefix: string; scopes: string; expiresAt: Date | null; user: User };

/**
 * A live personal access token and its owner, whatever its scopes: the caller checks those.
 * Revoked, expired and suspended-owner tokens are all simply unknown.
 */
export async function authenticatePersonalAccessToken(
  raw: string,
  client: PrismaClient = prisma,
): Promise<{ status: "ok"; record: PersonalAccessTokenRecord } | { status: "unauthorized" }> {
  const record = await client.personalAccessToken.findUnique({
    where: { tokenHash: hashApiToken(raw) },
    include: { user: true },
  });
  if (!record || record.revokedAt) return { status: "unauthorized" };
  if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
    return { status: "unauthorized" };
  }
  // De-provisioning has to reach machine access too, or a suspended user's integrations keep
  // reading their data. Bumping `tokenVersion` only revokes browser sessions, not bearer tokens.
  if (record.user.disabledAt) return { status: "unauthorized" };
  return { status: "ok", record };
}

/** Best-effort usage stamp; must never block or fail the request. */
export function stampPersonalAccessTokenUse(id: string, client: PrismaClient = prisma): void {
  void client.personalAccessToken
    .update({ where: { id }, data: { lastUsedAt: new Date() } })
    .catch(() => {});
}
