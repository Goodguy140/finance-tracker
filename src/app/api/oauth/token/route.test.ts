import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  enforceSlidingWindowRateLimit: vi.fn(async () => {}),
}));
vi.mock("@/lib/ops-settings", () => ({ getMcpConnectorsEnabled: vi.fn(async () => true) }));
vi.mock("@/lib/audit-log", async (original) => ({
  ...(await original<typeof import("@/lib/audit-log")>()),
  recordAuditLog: vi.fn(async () => {}),
}));
vi.mock("@/lib/mcp/oauth", () => ({ exchangeMcpAuthCode: vi.fn(), refreshMcpConnection: vi.fn() }));

const { getMcpConnectorsEnabled } = await import("@/lib/ops-settings");
const { recordAuditLog } = await import("@/lib/audit-log");
const { exchangeMcpAuthCode, refreshMcpConnection } = await import("@/lib/mcp/oauth");
const { mcpResourceUrl } = await import("@/lib/mcp/config");
const { POST } = await import("./route");

const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const connection = { id: "c1", userId: "u1", clientHost: "claude.ai", clientName: "Claude", scopes: "finance:read" };
const tokens = { access_token: "ftm_a", token_type: "Bearer", expires_in: 3600, refresh_token: "ftmr_r", scope: "finance:read" };

/** Claude posts a form body, as RFC 6749 says. */
const tokenRequest = (fields: Record<string, string>) =>
  POST(
    new Request("http://localhost/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    }),
  );

describe("POST /api/oauth/token", () => {
  beforeEach(() => {
    vi.mocked(getMcpConnectorsEnabled).mockResolvedValue(true);
    vi.mocked(recordAuditLog).mockClear();
    vi.mocked(exchangeMcpAuthCode).mockReset();
    vi.mocked(refreshMcpConnection).mockReset();
  });

  it("exchanges a code from a form body, uncached, and logs the connection", async () => {
    vi.mocked(exchangeMcpAuthCode).mockResolvedValue({ ok: true, tokens, connection, user: { id: "u1" }, replaced: 1 } as never);
    const res = await tokenRequest({
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "the-verifier",
      client_id: CLAUDE,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      resource: mcpResourceUrl(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(tokens);
    expect(exchangeMcpAuthCode).toHaveBeenCalledWith({
      code: "the-code",
      codeVerifier: "the-verifier",
      clientId: CLAUDE,
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
    });
    expect(vi.mocked(recordAuditLog).mock.calls[0][1]).toMatchObject({
      userId: "u1",
      action: "mcp_connected",
      metadata: { app: "claude.ai", replaced: 1 },
    });
  });

  it("logs a refresh token used twice and answers invalid_grant", async () => {
    vi.mocked(refreshMcpConnection).mockResolvedValue({
      ok: false,
      error: "invalid_grant",
      description: "This refresh token is no longer valid.",
      reused: connection,
    } as never);
    const res = await tokenRequest({ grant_type: "refresh_token", refresh_token: "ftmr_old", client_id: CLAUDE });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_grant");
    expect(vi.mocked(recordAuditLog).mock.calls[0][1]).toMatchObject({
      userId: "u1",
      action: "mcp_refresh_token_reused",
      targetId: "c1",
    });
  });

  it("issues nothing while AI apps are off, to a client sending a secret, or for another resource", async () => {
    vi.mocked(getMcpConnectorsEnabled).mockResolvedValue(false);
    const off = await tokenRequest({ grant_type: "refresh_token", refresh_token: "ftmr_r", client_id: CLAUDE });
    expect((await off.json()).error).toBe("access_denied");

    vi.mocked(getMcpConnectorsEnabled).mockResolvedValue(true);
    const secret = await tokenRequest({ grant_type: "refresh_token", refresh_token: "ftmr_r", client_id: CLAUDE, client_secret: "s" });
    expect(secret.status).toBe(401);
    expect((await secret.json()).error).toBe("invalid_client");

    const elsewhere = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: "ftmr_r",
      client_id: CLAUDE,
      resource: "https://elsewhere.example/api/mcp",
    });
    expect((await elsewhere.json()).error).toBe("invalid_target");

    expect(refreshMcpConnection).not.toHaveBeenCalled();
    expect(recordAuditLog).not.toHaveBeenCalled();
  });
});
