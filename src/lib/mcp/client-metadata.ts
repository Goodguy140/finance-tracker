import { allowedMcpClientHosts } from "@/lib/mcp/config";

/**
 * Which app is asking: OAuth Client ID Metadata Documents (CIMD,
 * draft-ietf-oauth-client-id-metadata-document), the way Claude identifies itself. The
 * `client_id` is an https URL; this server fetches it and reads the app's name and the
 * addresses its sign-in may return to. There is no registration endpoint, so nobody can
 * register a look-alike app with a return address of their choosing.
 *
 * Trust comes from the URL's host, so only hosts on an allowlist are accepted
 * (`allowedMcpClientHosts`, claude.ai by default), and the app is named on the consent page by
 * that host: the document's own `client_name` is whatever its author wrote.
 */

export type McpClient = {
  clientId: string;
  /** The `client_id`'s host, lowercase: what names the app. */
  host: string;
  /** `client_name` from the document, if it has one. */
  name: string | null;
  redirectUris: string[];
};

/**
 * Claude's own documents, as published on 2026-12-11. They are fetched like any other; these
 * copies are used only when the fetch fails (claude.ai sits behind a bot check that could
 * one day turn a server away), so a stale copy can at worst refuse a sign-in, never widen one:
 * the return address must still be one of these.
 */
export const KNOWN_MCP_CLIENTS: Record<string, McpClient> = {
  "https://claude.ai/oauth/mcp-oauth-client-metadata": {
    clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    host: "claude.ai",
    name: "Claude",
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
  },
  "https://claude.ai/oauth/claude-code-client-metadata": {
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    host: "claude.ai",
    name: "Claude Code",
    redirectUris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  },
};

const CLIENT_ID_MAX = 500;
const CLIENT_NAME_MAX = 80;
const DOCUMENT_MAX_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
const CACHE_TTL_MS = 5 * 60_000;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type ClientIdCheck = { ok: true; clientId: string; host: string } | { ok: false; error: string };

/** A `client_id` this server will look up: an https URL with a path, on an allowed host. */
export function checkMcpClientId(raw: string | undefined, allowedHosts: string[] = allowedMcpClientHosts()): ClientIdCheck {
  if (!raw) return { ok: false, error: "This sign-in link doesn't say which app is asking." };
  if (raw.length > CLIENT_ID_MAX) return { ok: false, error: "This sign-in link names an app this server doesn't know." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "This sign-in link names an app this server doesn't know." };
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.pathname === "/" || url.href !== raw) {
    return { ok: false, error: "This sign-in link names an app this server doesn't know." };
  }
  const host = url.hostname.toLowerCase();
  if (url.port !== "" || !allowedHosts.includes(host)) {
    return {
      ok: false,
      error: `This server only lets ${listHosts(allowedHosts)} connect, and this request came from ${host}.`,
    };
  }
  return { ok: true, clientId: raw, host };
}

function listHosts(hosts: string[]): string {
  return hosts.length === 1 ? hosts[0] : `${hosts.slice(0, -1).join(", ")} or ${hosts.at(-1)}`;
}

/** The document's fields this server uses, or null when it is not a usable document for `clientId`. */
export function parseClientDocument(clientId: string, host: string, body: unknown): McpClient | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const doc = body as Record<string, unknown>;
  if (doc.client_id !== clientId) return null;
  // A public client only: this server never holds a secret for an app.
  if (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== "none") return null;
  const redirectUris = Array.isArray(doc.redirect_uris)
    ? doc.redirect_uris.filter((uri): uri is string => typeof uri === "string" && uri.length <= 500)
    : [];
  if (redirectUris.length === 0) return null;
  const name =
    typeof doc.client_name === "string"
      ? doc.client_name.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, CLIENT_NAME_MAX) || null
      : null;
  return { clientId, host, name, redirectUris };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const cache = new Map<string, { client: McpClient; expiresAt: number }>();

export function clearMcpClientCache() {
  cache.clear();
}

/**
 * Reads the app's document: from a five-minute cache, else from its URL (no redirects, five
 * seconds, 16 KB at most), else, for Claude's own documents only, from `KNOWN_MCP_CLIENTS`.
 */
export async function loadMcpClient(
  checked: { clientId: string; host: string },
  options: { fetchImpl?: Fetch; now?: number } = {},
): Promise<McpClient | null> {
  const now = options.now ?? Date.now();
  const hit = cache.get(checked.clientId);
  if (hit && hit.expiresAt > now) return hit.client;
  const fetched = await fetchDocument(checked, options.fetchImpl ?? fetch);
  if (fetched) {
    cache.set(checked.clientId, { client: fetched, expiresAt: now + CACHE_TTL_MS });
    return fetched;
  }
  return KNOWN_MCP_CLIENTS[checked.clientId] ?? null;
}

async function fetchDocument(checked: { clientId: string; host: string }, fetchImpl: Fetch): Promise<McpClient | null> {
  try {
    const response = await fetchImpl(checked.clientId, {
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (text.length > DOCUMENT_MAX_BYTES) return null;
    return parseClientDocument(checked.clientId, checked.host, JSON.parse(text));
  } catch {
    return null;
  }
}

export type RedirectCheck = { ok: true; redirectUri: string; loopback: boolean } | { ok: false; error: string };

const REDIRECT_REFUSED = "This sign-in link would send you somewhere the app didn't register. Start again from the app.";

/**
 * The return address must be one the app's document lists, exactly. Two refinements:
 * - A loopback address (Claude Code on this computer) is matched without its port, which the
 *   app picks when it starts listening (RFC 8252 §7.3; `localhost` as well, since Claude Code
 *   lists it).
 * - Any other address must be https on the app's own host, so a document on an allowed host
 *   cannot send a code to some other site.
 */
export function checkRedirectUri(client: McpClient, raw: string | undefined): RedirectCheck {
  if (!raw) return { ok: false, error: REDIRECT_REFUSED };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: REDIRECT_REFUSED };
  }
  if (url.hash || url.username || url.password) return { ok: false, error: REDIRECT_REFUSED };

  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    const matches = client.redirectUris.some((registered) => {
      try {
        const r = new URL(registered);
        return (
          r.protocol === "http:" &&
          r.hostname === url.hostname &&
          r.pathname === url.pathname &&
          r.search === url.search
        );
      } catch {
        return false;
      }
    });
    return matches ? { ok: true, redirectUri: raw, loopback: true } : { ok: false, error: REDIRECT_REFUSED };
  }

  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== client.host) return { ok: false, error: REDIRECT_REFUSED };
  return client.redirectUris.includes(raw) ? { ok: true, redirectUri: raw, loopback: false } : { ok: false, error: REDIRECT_REFUSED };
}
