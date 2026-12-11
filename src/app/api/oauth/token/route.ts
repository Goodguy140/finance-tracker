import { NextResponse } from "next/server";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { clientIpFromForwardingHeaders } from "@/lib/client-ip";
import { mcpResourceUrl } from "@/lib/mcp/config";
import { exchangeMcpAuthCode, refreshMcpConnection, type McpGrantResult } from "@/lib/mcp/oauth";
import { getMcpConnectorsEnabled } from "@/lib/ops-settings";
import { prisma } from "@/lib/prisma";
import { enforceSlidingWindowRateLimit, RateLimitExceededError } from "@/lib/rate-limit";

// Called by the AI app's servers, with no session: the code and its PKCE verifier, or a
// refresh token, are the credential (`src/lib/mcp/oauth.ts`).
export const dynamic = "force-dynamic";

const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;

function oauthError(error: string, description: string, status = 400) {
  return NextResponse.json({ error, error_description: description }, { status, headers: NO_STORE });
}

/** RFC 6749 says a form body; JSON is read too, since nothing is lost by it. */
async function readParams(request: Request): Promise<Record<string, string> | null> {
  try {
    if ((request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
      return Object.fromEntries(new URLSearchParams(await request.text()));
    }
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    return Object.fromEntries(Object.entries(body).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return null;
  }
}

/**
 * POST /api/oauth/token
 *   grant_type=authorization_code&code=…&code_verifier=…&client_id=…&redirect_uri=…[&resource=…]
 *   grant_type=refresh_token&refresh_token=…&client_id=…[&resource=…]
 * The AI connector's token endpoint: public clients only (no secret), so the code needs its
 * PKCE verifier and both grants need the `client_id` the tokens were issued to.
 */
export async function POST(request: Request) {
  const ip = clientIpFromForwardingHeaders(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
  try {
    await enforceSlidingWindowRateLimit(`mcp-token:${ip ?? "unknown"}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS, "Rate limit exceeded.");
  } catch (err) {
    if (!(err instanceof RateLimitExceededError)) throw err;
    return NextResponse.json(
      { error: "slow_down", error_description: "Too many requests. Try again shortly." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } },
    );
  }

  if (!(await getMcpConnectorsEnabled())) {
    return oauthError("access_denied", "AI apps can't connect to this server. A server admin can turn this on.");
  }

  const params = await readParams(request);
  if (!params) return oauthError("invalid_request", "Send the parameters as a form body.");
  if (params.client_secret) {
    return oauthError("invalid_client", "This server only has public clients; send no client secret.", 401);
  }
  if (!params.client_id) return oauthError("invalid_request", "Send the client_id.");
  if (params.resource !== undefined && params.resource !== mcpResourceUrl()) {
    return oauthError("invalid_target", `Tokens from this server are only for ${mcpResourceUrl()}.`);
  }

  let result: McpGrantResult;
  if (params.grant_type === "authorization_code") {
    result = await exchangeMcpAuthCode({
      code: params.code ?? "",
      codeVerifier: params.code_verifier ?? "",
      clientId: params.client_id,
      redirectUri: params.redirect_uri ?? "",
    });
    if (result.ok) {
      await recordAuditLog(prisma, {
        userId: result.user.id,
        action: AUDIT_ACTIONS.mcp_connected,
        targetType: "mcp_connection",
        targetId: result.connection.id,
        metadata: {
          app: result.connection.clientHost,
          name: result.connection.clientName,
          scopes: result.connection.scopes,
          replaced: result.replaced ?? 0,
        },
        headers: request.headers,
      });
    }
  } else if (params.grant_type === "refresh_token") {
    result = await refreshMcpConnection({ refreshToken: params.refresh_token ?? "", clientId: params.client_id });
    if (!result.ok && result.reused) {
      await recordAuditLog(prisma, {
        userId: result.reused.userId,
        action: AUDIT_ACTIONS.mcp_refresh_token_reused,
        targetType: "mcp_connection",
        targetId: result.reused.id,
        metadata: { app: result.reused.clientHost, name: result.reused.clientName, ended: true },
        headers: request.headers,
      });
    }
  } else {
    return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }

  if (!result.ok) return oauthError(result.error, result.description);
  return NextResponse.json(result.tokens, { headers: NO_STORE });
}
