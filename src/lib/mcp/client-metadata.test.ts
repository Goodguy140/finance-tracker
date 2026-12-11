import { beforeEach, describe, expect, it } from "vitest";
import {
  KNOWN_MCP_CLIENTS,
  checkMcpClientId,
  checkRedirectUri,
  clearMcpClientCache,
  loadMcpClient,
  parseClientDocument,
  type McpClient,
} from "./client-metadata";
import { allowedMcpClientHosts } from "./config";

const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata";

describe("checkMcpClientId", () => {
  it("accepts an https document URL on an allowed host", () => {
    expect(checkMcpClientId(CLAUDE, ["claude.ai"])).toEqual({ ok: true, clientId: CLAUDE, host: "claude.ai" });
  });

  it("refuses other hosts, naming the one that asked", () => {
    const result = checkMcpClientId("https://claude.ai.evil.example/oauth/x", ["claude.ai"]);
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toContain("claude.ai.evil.example");
  });

  it("refuses anything that is not a plain https URL with a path", () => {
    for (const raw of [
      undefined,
      "claude",
      "http://claude.ai/oauth/x",
      "https://claude.ai/",
      "https://claude.ai:8443/oauth/x",
      "https://user@claude.ai/oauth/x",
      "https://claude.ai/oauth/x#frag",
      "https://CLAUDE.ai/oauth/x",
    ]) {
      expect(checkMcpClientId(raw, ["claude.ai"]).ok, String(raw)).toBe(false);
    }
  });

  it("reads extra hosts from MCP_ALLOWED_CLIENT_HOSTS, which replaces the default", () => {
    expect(allowedMcpClientHosts(undefined)).toEqual(["claude.ai"]);
    expect(allowedMcpClientHosts(" Example.com, claude.ai ,bad host,localhost")).toEqual(["example.com", "claude.ai"]);
    expect(allowedMcpClientHosts(",,")).toEqual(["claude.ai"]);
  });
});

describe("parseClientDocument", () => {
  const doc = {
    client_id: CLAUDE,
    client_name: "Claude\u0007",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback", 42],
    token_endpoint_auth_method: "none",
  };

  it("keeps the name, cleaned, and the string return addresses", () => {
    expect(parseClientDocument(CLAUDE, "claude.ai", doc)).toEqual({
      clientId: CLAUDE,
      host: "claude.ai",
      name: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    });
  });

  it("refuses a document for another client_id, a confidential client, or one with nowhere to return", () => {
    expect(parseClientDocument(CLAUDE, "claude.ai", { ...doc, client_id: CLAUDE_CODE })).toBeNull();
    expect(parseClientDocument(CLAUDE, "claude.ai", { ...doc, token_endpoint_auth_method: "client_secret_basic" })).toBeNull();
    expect(parseClientDocument(CLAUDE, "claude.ai", { ...doc, redirect_uris: [] })).toBeNull();
    expect(parseClientDocument(CLAUDE, "claude.ai", [doc])).toBeNull();
  });
});

describe("loadMcpClient", () => {
  beforeEach(() => clearMcpClientCache());

  const served = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

  it("fetches the document and caches it for five minutes", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(JSON.stringify({ client_id: "https://claude.ai/oauth/x", redirect_uris: ["https://claude.ai/cb"] }));
    };
    const checked = { clientId: "https://claude.ai/oauth/x", host: "claude.ai" };
    const first = await loadMcpClient(checked, { fetchImpl, now: 0 });
    await loadMcpClient(checked, { fetchImpl, now: 4 * 60_000 });
    expect(first?.redirectUris).toEqual(["https://claude.ai/cb"]);
    expect(calls).toBe(1);
    await loadMcpClient(checked, { fetchImpl, now: 6 * 60_000 });
    expect(calls).toBe(2);
  });

  it("falls back to Claude's published document when claude.ai can't be reached, and only for Claude", async () => {
    const down = async () => new Response("Just a moment...", { status: 403 });
    expect(await loadMcpClient({ clientId: CLAUDE, host: "claude.ai" }, { fetchImpl: down })).toEqual(KNOWN_MCP_CLIENTS[CLAUDE]);
    expect(await loadMcpClient({ clientId: "https://claude.ai/oauth/other", host: "claude.ai" }, { fetchImpl: down })).toBeNull();
  });

  it("uses what the document says over the stored copy when it loads", async () => {
    const client = await loadMcpClient(
      { clientId: CLAUDE, host: "claude.ai" },
      { fetchImpl: served({ client_id: CLAUDE, client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/new_callback"] }) },
    );
    expect(client?.redirectUris).toEqual(["https://claude.ai/api/mcp/new_callback"]);
  });
});

describe("checkRedirectUri", () => {
  const claude: McpClient = KNOWN_MCP_CLIENTS[CLAUDE];
  const claudeCode: McpClient = KNOWN_MCP_CLIENTS[CLAUDE_CODE];

  it("accepts exactly the address Claude lists", () => {
    expect(checkRedirectUri(claude, "https://claude.ai/api/mcp/auth_callback")).toEqual({
      ok: true,
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      loopback: false,
    });
    expect(checkRedirectUri(claude, "https://claude.ai/api/mcp/auth_callback/").ok).toBe(false);
    expect(checkRedirectUri(claude, "https://claude.ai/api/mcp/auth_callback?x=1").ok).toBe(false);
    expect(checkRedirectUri(claude, undefined).ok).toBe(false);
  });

  it("matches Claude Code's loopback addresses on any port, but only their listed path", () => {
    expect(checkRedirectUri(claudeCode, "http://localhost:3118/callback")).toMatchObject({ ok: true, loopback: true });
    expect(checkRedirectUri(claudeCode, "http://127.0.0.1:51234/callback")).toMatchObject({ ok: true, loopback: true });
    expect(checkRedirectUri(claudeCode, "http://localhost:3118/other").ok).toBe(false);
    expect(checkRedirectUri(claudeCode, "http://[::1]:3118/callback").ok).toBe(false);
    // The hosted Claude app registered no loopback address, so it gets none.
    expect(checkRedirectUri(claude, "http://localhost:3118/callback").ok).toBe(false);
  });

  it("refuses a listed https address on another host than the app's own", () => {
    const sneaky: McpClient = { ...claude, redirectUris: ["https://evil.example/cb", "https://claude.ai/cb"] };
    expect(checkRedirectUri(sneaky, "https://evil.example/cb").ok).toBe(false);
    expect(checkRedirectUri(sneaky, "https://claude.ai/cb").ok).toBe(true);
    expect(checkRedirectUri({ ...claude, redirectUris: ["http://claude.ai/cb"] }, "http://claude.ai/cb").ok).toBe(false);
  });
});
