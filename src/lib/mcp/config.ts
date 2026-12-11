import { getWebAuthnRp } from "@/lib/webauthn-rp";

/**
 * The AI connector (MCP): Claude, on claude.ai or in Claude Code, reads a person's finances
 * through `/api/mcp` once they have allowed it on `/oauth/authorize`. This server is both the
 * MCP server and the OAuth authorization server that issues its tokens; both live on the
 * public origin (`NEXTAUTH_URL`), as passkeys do.
 *
 * Off unless a server admin turns it on (`getMcpConnectorsEnabled`, `MCP_CONNECTORS`).
 */

export const MCP_SCOPES = {
  /** Every read tool. */
  read: "finance:read",
  /**
   * The write tools: small, one-entry changes (`write-tools.ts`). Always granted with `read`,
   * and only when the person ticks "Also let it make changes" on the Allow page.
   */
  write: "finance:write",
} as const;

/** Scopes a token can carry. */
export const SUPPORTED_MCP_SCOPES: readonly string[] = [MCP_SCOPES.read, MCP_SCOPES.write];

/**
 * Asked for by clients that want a refresh token. Every connection gets one, so this adds
 * nothing to a token; it is accepted so a request that names it is not refused.
 */
export const OFFLINE_ACCESS_SCOPE = "offline_access";

export const MCP_PATH = "/api/mcp";
export const MCP_AUTHORIZE_PATH = "/oauth/authorize";
export const MCP_TOKEN_PATH = "/api/oauth/token";

/** An access token lasts an hour; the app refreshes it before then. */
export const MCP_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
/** The code `/oauth/authorize` hands back must be traded within a minute. */
export const MCP_AUTH_CODE_TTL_MS = 60_000;
/** A connection nobody has used (no tool call, no refresh) for this long ends on its own. */
export const MCP_CONNECTION_IDLE_DAYS = 30;
/** Connected AI apps per account; an idle one still takes a slot until it ends. */
export const MAX_MCP_CONNECTIONS = 10;
/**
 * Two refreshes racing with the same refresh token: the loser presents the token the winner
 * just replaced. Within this window that is a race, answered `invalid_grant` and nothing more;
 * after it, the old token being used again means it was copied, and the connection ends.
 */
export const MCP_REFRESH_REUSE_GRACE_MS = 60_000;

/**
 * Hosts whose Client ID Metadata Documents this server accepts as a `client_id`, i.e. which
 * apps may ask. Claude's two documents live on claude.ai (`client-metadata.ts`).
 */
export const DEFAULT_MCP_CLIENT_HOSTS: readonly string[] = ["claude.ai"];
export const MCP_CLIENT_HOSTS_ENV = "MCP_ALLOWED_CLIENT_HOSTS";

/** `MCP_ALLOWED_CLIENT_HOSTS` (comma-separated host names) replaces the default list when set. */
export function allowedMcpClientHosts(raw: string | undefined = process.env[MCP_CLIENT_HOSTS_ENV]): string[] {
  const hosts = (raw ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => /^[a-z0-9.-]+$/.test(host) && host.includes("."));
  return hosts.length > 0 ? [...new Set(hosts)] : [...DEFAULT_MCP_CLIENT_HOSTS];
}

/** This server's public origin, which is also the OAuth issuer identifier. */
export function mcpIssuer(nextAuthUrl?: string): string {
  return getWebAuthnRp(nextAuthUrl).origin;
}

/** The MCP server's URL: what a person pastes into Claude, and the tokens' only audience. */
export function mcpResourceUrl(issuer: string = mcpIssuer()): string {
  return `${issuer}${MCP_PATH}`;
}

/**
 * Where the resource's RFC 9728 metadata lives: the well-known prefix inserted before the
 * resource's path, as clients look for it. `/.well-known/oauth-protected-resource` alone
 * answers the same, for clients that try the root first.
 */
export const MCP_RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;

export function mcpResourceMetadataUrl(issuer: string = mcpIssuer()): string {
  return `${issuer}${MCP_RESOURCE_METADATA_PATH}`;
}

/** RFC 8414 authorization server metadata, served at `/.well-known/oauth-authorization-server`. */
export function authorizationServerMetadata(issuer: string = mcpIssuer()) {
  return {
    issuer,
    authorization_endpoint: `${issuer}${MCP_AUTHORIZE_PATH}`,
    token_endpoint: `${issuer}${MCP_TOKEN_PATH}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    // Apps identify themselves with a Client ID Metadata Document and are public clients
    // (PKCE, no secret). There is no registration endpoint: Claude uses this instead.
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    scopes_supported: [...SUPPORTED_MCP_SCOPES, OFFLINE_ACCESS_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

/** RFC 9728 protected resource metadata for `/api/mcp`. */
export function protectedResourceMetadata(issuer: string = mcpIssuer()) {
  return {
    resource: mcpResourceUrl(issuer),
    authorization_servers: [issuer],
    scopes_supported: [...SUPPORTED_MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Finance Tracker",
  };
}
