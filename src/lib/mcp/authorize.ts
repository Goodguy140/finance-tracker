import { checkMcpClientId, checkRedirectUri, loadMcpClient, type McpClient } from "@/lib/mcp/client-metadata";
import { allowedMcpClientHosts, mcpIssuer, mcpResourceUrl } from "@/lib/mcp/config";
import { mcpRedirectUrl, parseMcpAuthorizeParams, type McpAuthorizeParams } from "@/lib/mcp/oauth";
import { getMcpConnectorsEnabled } from "@/lib/ops-settings";

type Param = string | string[] | undefined;

export type McpAuthorizeRequest = {
  client: McpClient;
  redirectUri: string;
  /** The return address is on this computer (Claude Code), not the app's website. */
  loopback: boolean;
  params: McpAuthorizeParams;
  issuer: string;
  /** Where Cancel goes: back to the app with `error=access_denied`. */
  cancelUrl: string;
};

export type ResolvedMcpAuthorize =
  | { status: "disabled" }
  /** Not sent back to the app: its identity or return address could not be trusted. */
  | { status: "refused"; error: string }
  /** The app is known, the request is not usable; the person can go back with the error. */
  | { status: "invalid"; error: string; returnUrl: string; appHost: string }
  | { status: "ok"; request: McpAuthorizeRequest };

function single(value: Param): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Everything `/oauth/authorize` and its Allow action check, in order: the feature is on, the
 * `client_id` is on an allowed host, its document loads, the return address is one it lists,
 * then the rest of the request. Only once the return address is the app's own does an error go
 * back to it; before that the page just says what is wrong (RFC 6749 §4.1.2.1).
 */
export async function resolveMcpAuthorizeRequest(
  query: Record<string, Param>,
  deps: {
    enabled?: () => Promise<boolean>;
    loadClient?: typeof loadMcpClient;
    issuer?: string;
    allowedHosts?: string[];
  } = {},
): Promise<ResolvedMcpAuthorize> {
  if (!(await (deps.enabled ?? getMcpConnectorsEnabled)())) return { status: "disabled" };
  const issuer = deps.issuer ?? mcpIssuer();

  const checked = checkMcpClientId(single(query.client_id), deps.allowedHosts ?? allowedMcpClientHosts());
  if (!checked.ok) return { status: "refused", error: checked.error };
  const client = await (deps.loadClient ?? loadMcpClient)(checked);
  if (!client) {
    return { status: "refused", error: `Couldn't read ${checked.host}'s app details. Try again in a minute.` };
  }
  const redirect = checkRedirectUri(client, single(query.redirect_uri));
  if (!redirect.ok) return { status: "refused", error: redirect.error };

  const rawState = single(query.state);
  const state = rawState !== undefined && /^[\x20-\x7e]{1,500}$/.test(rawState) ? rawState : null;
  const parsed = parseMcpAuthorizeParams(query, mcpResourceUrl(issuer));
  if (!parsed.ok) {
    return {
      status: "invalid",
      error: parsed.description,
      returnUrl: mcpRedirectUrl(redirect.redirectUri, { error: parsed.error, description: parsed.description }, state, issuer),
      appHost: client.host,
    };
  }
  return {
    status: "ok",
    request: {
      client,
      redirectUri: redirect.redirectUri,
      loopback: redirect.loopback,
      params: parsed.params,
      issuer,
      cancelUrl: mcpRedirectUrl(redirect.redirectUri, { error: "access_denied" }, parsed.params.state, issuer),
    },
  };
}

/** The query `/oauth/authorize` was opened with, as the Allow form posts it back. */
export const MCP_AUTHORIZE_FIELDS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;
