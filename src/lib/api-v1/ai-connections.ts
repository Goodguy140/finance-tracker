import { UserRole, type PrismaClient, type User } from "@prisma/client";
import { API_SCOPES, parseScopes } from "@/lib/api-token";
import { appleAppId } from "@/lib/apple-app-site";
import { confirmAppIdentity, factorsOf, readProof, type AppIdentityDeps } from "@/lib/app-identity";
import { claudeCodeCommand } from "@/lib/mcp/claude-code-command";
import { MCP_CONNECTION_IDLE_DAYS, mcpResourceUrl } from "@/lib/mcp/config";
import { endMcpConnection, mcpReturnsTo, setMcpConnectionChanges, setMcpConnectorsSwitch } from "@/lib/mcp/manage";
import { listMcpConnections, mcpScopesIncludeWrite } from "@/lib/mcp/oauth";
import { getOpsSettingsStatus } from "@/lib/ops-settings";
import { createPersonalAccessToken, revokePersonalAccessToken } from "@/lib/personal-access-tokens";
import { API_TOKEN_EXPIRY_CHOICES } from "@/lib/validation";

/**
 * The phone app's AI apps screen (`/api/v1/app/ai`): what Settings → Security → Connected AI
 * apps, the Claude Code tokens on Settings → Developer and, for a server admin, Integrations →
 * AI apps show on the website, with the same changes. Device tokens only.
 *
 * Taking access away (Disconnect, Stop changes, Revoke) asks nothing more, as on the website.
 * Giving it (Allow changes, a new token, the admin switch either way) needs "confirm it's you"
 * in the request: Face ID with a passkey, or an authenticator code (`src/lib/app-identity.ts`).
 */

const CLAUDE_CODE_SCOPES: readonly string[] = [API_SCOPES.mcpRead, API_SCOPES.mcpWrite];

type Failure = { ok: false; status: 400 | 401 | 403 | 404 | 409 | 429; error: string };

/** `GET /api/v1/app/ai`. */
export async function loadAppAi(db: PrismaClient, user: Pick<User, "id" | "role">, now = new Date()) {
  const [connections, tokens, ops, factors, everyConnection] = await Promise.all([
    listMcpConnections(user.id, db, now.getTime()),
    db.personalAccessToken.findMany({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, tokenPrefix: true, scopes: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    }),
    getOpsSettingsStatus(db),
    factorsOf(db, user.id),
    user.role === UserRole.SERVER_ADMIN ? db.mcpConnection.count() : Promise.resolve(0),
  ]);
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return {
    /** Whether AI apps may connect to this server at all. */
    enabled: ops.mcpConnectors.value,
    /** What to paste into Claude's connector settings, and the address in the Claude Code command. */
    connectorUrl: mcpResourceUrl(),
    idleDays: MCP_CONNECTION_IDLE_DAYS,
    connections: connections.map((c) => ({
      id: c.id,
      name: c.clientName ?? c.clientHost,
      host: c.clientHost,
      canChange: mcpScopesIncludeWrite(c.scopes.split(" ")),
      returnsTo: mcpReturnsTo(c.redirectUri),
      createdAt: c.createdAt.toISOString(),
      lastUsedAt: iso(c.lastUsedAt),
    })),
    /** Personal access tokens that may use the connector (Claude Code); other tokens stay on the website. */
    tokens: tokens
      .filter((t) => parseScopes(t.scopes).some((s) => CLAUDE_CODE_SCOPES.includes(s)))
      .map((t) => {
        const scopes = parseScopes(t.scopes);
        return {
          id: t.id,
          name: t.name,
          prefix: t.tokenPrefix,
          canChange: scopes.includes(API_SCOPES.mcpWrite),
          /** What else it may do over `/api/v1`, as the website names scopes. */
          otherScopes: scopes.filter((s) => !CLAUDE_CODE_SCOPES.includes(s)),
          createdAt: t.createdAt.toISOString(),
          lastUsedAt: iso(t.lastUsedAt),
          expiresAt: iso(t.expiresAt),
        };
      }),
    /** What confirming it's you can use: Face ID needs a passkey (and the server set up for the app), a code an authenticator app. */
    factors: { passkey: factors.passkeys > 0, code: factors.totp },
    appLinking: appleAppId() !== null,
    /** Server admins only: the switch for everyone, whether `MCP_CONNECTORS` pins it, and every account's connections. */
    admin:
      user.role === UserRole.SERVER_ADMIN
        ? { enabled: ops.mcpConnectors.value, pinned: ops.mcpConnectors.source === "environment", connections: everyConnection }
        : null,
  };
}

function fields(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

const NO_FACTOR =
  "Confirming it's you here needs a passkey or an authenticator app, and your account has neither. Do this on the website instead.";

/** `DELETE /api/v1/app/ai/connections/:id`: Disconnect. */
export async function endAppAiConnection(db: PrismaClient, userId: string, connectionId: string, headers?: Headers): Promise<{ ok: true } | Failure> {
  const ended = await endMcpConnection(db, { userId, connectionId, by: "app", headers });
  return ended ? { ok: true } : { ok: false, status: 404, error: "That app is already disconnected." };
}

/** `PATCH /api/v1/app/ai/connections/:id` `{ canChange, stepUp? | code? }`: Allow changes (confirmed) or Stop changes. */
export async function setAppAiConnectionChanges(
  deps: AppIdentityDeps,
  userId: string,
  connectionId: string,
  body: unknown,
  headers?: Headers,
): Promise<{ ok: true; canChange: boolean } | Failure> {
  const { canChange } = fields(body);
  if (typeof canChange !== "boolean") return { ok: false, status: 400, error: "Say whether it may make changes (canChange)." };
  if (canChange) {
    const confirmed = await confirmAppIdentity(deps, userId, readProof(body), NO_FACTOR);
    if (!confirmed.ok) return confirmed;
  }
  const updated = await setMcpConnectionChanges(deps.db, { userId, connectionId, allow: canChange, by: "app", headers });
  if (!updated) return { ok: false, status: 404, error: "That app is no longer connected." };
  return { ok: true, canChange: mcpScopesIncludeWrite(updated.scopes.split(" ")) };
}

/**
 * `POST /api/v1/app/ai/tokens` `{ name, canChange, expiresInDays, stepUp? | code? }`: a token for
 * Claude Code, shown once with the command that adds it. Same bar as the website: a fresh second factor.
 */
export async function createAppAiToken(deps: AppIdentityDeps, userId: string, body: unknown, headers?: Headers) {
  const f = fields(body);
  const name = typeof f.name === "string" ? f.name.trim() : "";
  if (name.length < 1 || name.length > 60) return { ok: false as const, status: 400 as const, error: "Give the token a name (1–60 characters)." };
  if (typeof f.canChange !== "boolean") return { ok: false as const, status: 400 as const, error: "Say whether Claude Code may make changes (canChange)." };
  const expiresInDays = f.expiresInDays === undefined ? "90" : f.expiresInDays;
  if (typeof expiresInDays !== "string" || !(API_TOKEN_EXPIRY_CHOICES as readonly string[]).includes(expiresInDays)) {
    return { ok: false as const, status: 400 as const, error: `expiresInDays is one of ${API_TOKEN_EXPIRY_CHOICES.join(", ")}.` };
  }
  const confirmed = await confirmAppIdentity(deps, userId, readProof(body), NO_FACTOR);
  if (!confirmed.ok) return confirmed;

  const created = await createPersonalAccessToken(deps.db, {
    userId,
    name,
    scopes: f.canChange ? [API_SCOPES.mcpRead, API_SCOPES.mcpWrite] : [API_SCOPES.mcpRead],
    expiresInDays,
    headers,
    by: "app",
  });
  if (!created.ok) return { ok: false as const, status: 409 as const, error: created.error };
  const connectorUrl = mcpResourceUrl();
  return {
    ok: true as const,
    token: {
      id: created.id,
      name: created.name,
      prefix: created.prefix,
      canChange: f.canChange,
      expiresAt: created.expiresAt?.toISOString() ?? null,
    },
    /** The token itself: shown once, never again. */
    secret: created.raw,
    command: claudeCodeCommand(connectorUrl, created.raw),
    /** False while AI apps are off on the server: the token won't work until an admin turns them on. */
    enabled: (await getOpsSettingsStatus(deps.db)).mcpConnectors.value,
  };
}

/** `DELETE /api/v1/app/ai/tokens/:id`: Revoke one of the Claude Code tokens the screen lists. */
export async function revokeAppAiToken(db: PrismaClient, userId: string, tokenId: string, headers?: Headers): Promise<{ ok: true } | Failure> {
  const revoked = await revokePersonalAccessToken(db, { userId, tokenId, headers, by: "app", onlyScopes: CLAUDE_CODE_SCOPES });
  return revoked ? { ok: true } : { ok: false, status: 404, error: "That token was already revoked." };
}

/**
 * `PUT /api/v1/app/ai/server` `{ enabled, stepUp? | code? }`: the server admin's AI apps switch.
 * Either way needs confirm it's you, as on the website; off ends every connection on the server.
 */
export async function setAppAiServerSwitch(
  deps: AppIdentityDeps,
  user: Pick<User, "id" | "role">,
  body: unknown,
  headers?: Headers,
): Promise<{ ok: true; enabled: boolean; ended: number } | Failure> {
  if (user.role !== UserRole.SERVER_ADMIN) return { ok: false, status: 403, error: "Only a server admin can turn AI apps on or off." };
  const { enabled } = fields(body);
  if (typeof enabled !== "boolean") return { ok: false, status: 400, error: "Say whether AI apps are on (enabled)." };
  const confirmed = await confirmAppIdentity(deps, user.id, readProof(body), NO_FACTOR);
  if (!confirmed.ok) return confirmed;
  const result = await setMcpConnectorsSwitch(deps.db, { userId: user.id, on: enabled, by: "app", headers });
  if (!result.ok) return { ok: false, status: 409, error: result.error };
  return result;
}

/** `GET /api/v1/app/ai/activity`'s query, and the website page's: anything unreadable is ignored. */
export function parseActivityQuery(params: URLSearchParams): { appId: string | null; changesOnly: boolean; before: string | null } {
  const short = (value: string | null) => (value && value.length <= 100 ? value : null);
  return {
    appId: short(params.get("app")),
    changesOnly: params.get("changes") === "1",
    before: short(params.get("before")),
  };
}
