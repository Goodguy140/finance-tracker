import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { resolveMcpAuthorizeRequest } from "./authorize";
import { KNOWN_MCP_CLIENTS } from "./client-metadata";

const ISSUER = "https://money.example.com";
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

const deps = {
  enabled: async () => true,
  loadClient: async ({ clientId }: { clientId: string }) => KNOWN_MCP_CLIENTS[clientId] ?? null,
  issuer: ISSUER,
  allowedHosts: ["claude.ai"],
};

const query = {
  response_type: "code",
  client_id: CLAUDE,
  redirect_uri: CALLBACK,
  code_challenge: crypto.createHash("sha256").update("v".repeat(50)).digest("base64url"),
  code_challenge_method: "S256",
  state: "abc",
  scope: "finance:read offline_access",
  resource: `${ISSUER}/api/mcp`,
};

describe("resolveMcpAuthorizeRequest", () => {
  it("says so while AI apps are turned off, before looking at anything else", async () => {
    expect(await resolveMcpAuthorizeRequest(query, { ...deps, enabled: async () => false })).toEqual({ status: "disabled" });
  });

  it("names Claude by its host and offers Cancel back to it", async () => {
    const resolved = await resolveMcpAuthorizeRequest(query, deps);
    if (resolved.status !== "ok") throw new Error(resolved.status);
    expect(resolved.request).toMatchObject({
      client: { host: "claude.ai", name: "Claude" },
      redirectUri: CALLBACK,
      loopback: false,
      params: { scopes: ["finance:read"], state: "abc" },
    });
    const cancel = new URL(resolved.request.cancelUrl);
    expect(Object.fromEntries(cancel.searchParams)).toEqual({ error: "access_denied", state: "abc", iss: ISSUER });
  });

  it("never sends anything to an app it can't identify or a return address the app didn't list", async () => {
    expect(await resolveMcpAuthorizeRequest({ ...query, client_id: "https://evil.example/cimd" }, deps)).toMatchObject({
      status: "refused",
    });
    expect(await resolveMcpAuthorizeRequest({ ...query, client_id: "https://claude.ai/oauth/unknown" }, deps)).toMatchObject({
      status: "refused",
    });
    expect(await resolveMcpAuthorizeRequest({ ...query, redirect_uri: "https://evil.example/cb" }, deps)).toMatchObject({
      status: "refused",
    });
  });

  it("sends other mistakes back to the app as OAuth errors", async () => {
    const resolved = await resolveMcpAuthorizeRequest({ ...query, code_challenge_method: "plain" }, deps);
    expect(resolved).toMatchObject({ status: "invalid", appHost: "claude.ai" });
    if (resolved.status !== "invalid") throw new Error(resolved.status);
    const back = new URL(resolved.returnUrl);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("error")).toBe("invalid_request");
    expect(back.searchParams.get("state")).toBe("abc");

    const scoped = await resolveMcpAuthorizeRequest({ ...query, scope: "finance:admin" }, deps);
    expect(scoped.status === "invalid" && new URL(scoped.returnUrl).searchParams.get("error")).toBe("invalid_scope");
  });
});
