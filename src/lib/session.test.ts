import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const getServerSession = vi.fn();
const redirect = vi.fn((path: string) => {
  throw new Error(`REDIRECT:${path}`);
});

vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique } } }));
vi.mock("@/lib/auth-options", () => ({ getAuthOptions: vi.fn(async () => ({})) }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("next/headers", () => ({ headers: vi.fn(), cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/mfa-session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mfa-session")>("@/lib/mfa-session");
  return { ...actual, getMfaState: vi.fn(async () => ({ verified: false, verifiedAt: null, method: null })) };
});

const { mfaRedirectPath, safeNextPath, MfaStepUpRequiredError, resolveSession, requireSessionUser, STALE_SESSION_PATH } =
  await import("./session");
const { cookies } = await import("next/headers");
const { signPayload } = await import("@/lib/mfa-session");
const { activityCookieName } = await import("@/lib/inactivity-session");

describe("resolveSession", () => {
  const dbUser = { id: "u1", email: "a@b.c", tokenVersion: 1, _count: { webAuthnCredentials: 0 }, totpCredential: null };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is anonymous without a session", async () => {
    getServerSession.mockResolvedValue(null);
    expect(await resolveSession()).toEqual({ status: "anonymous" });
    await expect(requireSessionUser()).rejects.toThrow("REDIRECT:/login");
  });

  it("is stale, not anonymous, when the token's user no longer exists", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1", tokenVersion: 1 } });
    findUnique.mockResolvedValue(null);
    expect(await resolveSession()).toEqual({ status: "stale", reason: "user_deleted" });
    await expect(requireSessionUser()).rejects.toThrow(`REDIRECT:${STALE_SESSION_PATH}`);
  });

  it("is stale when the account has been suspended", async () => {
    // Suspension must clear cookies like a revocation, not merely refuse: the proxy only
    // checks that a token exists, so a refused-but-kept cookie loops /login against /.
    getServerSession.mockResolvedValue({ user: { id: "u1", tokenVersion: 1 } });
    findUnique.mockResolvedValue({ ...dbUser, disabledAt: new Date("2026-02-03T00:00:00.000Z") });
    expect(await resolveSession()).toEqual({ status: "stale", reason: "user_disabled" });
    await expect(requireSessionUser()).rejects.toThrow(`REDIRECT:${STALE_SESSION_PATH}`);
  });

  it("is stale when the token version was revoked", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1", tokenVersion: 0 } });
    findUnique.mockResolvedValue(dbUser);
    expect(await resolveSession()).toEqual({ status: "stale", reason: "token_revoked" });
  });

  it("loads the user when the version matches", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1", tokenVersion: 1, sid: "s1", authAt: 5 } });
    findUnique.mockResolvedValue(dbUser);
    const resolution = await resolveSession();
    expect(resolution.status).toBe("ok");
    if (resolution.status === "ok") {
      expect(resolution.loaded.user.id).toBe("u1");
      expect(resolution.loaded.sid).toBe("s1");
      expect(resolution.loaded.authAt).toBe(5);
      expect(resolution.loaded.mfa.required).toBe(false);
    }
  });

  it("requires the second step for an authenticator app as for a passkey", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1", tokenVersion: 1, sid: "s1" } });
    findUnique.mockResolvedValue({ ...dbUser, totpCredential: { userId: "u1" } });
    const resolution = await resolveSession();
    expect(resolution.status === "ok" && resolution.loaded.mfa).toMatchObject({ required: true, totp: true, passkeyCount: 0 });
  });
});

describe("safeNextPath", () => {
  it("keeps same-origin relative paths", () => {
    expect(safeNextPath("/settings?tab=x")).toBe("/settings?tab=x");
  });

  it("refuses protocol-relative and absolute destinations", () => {
    expect(safeNextPath("//evil.example")).toBe("/");
    expect(safeNextPath("/\\evil.example")).toBe("/");
    expect(safeNextPath("https://evil.example")).toBe("/");
    expect(safeNextPath("settings")).toBe("/");
  });

  it("refuses paths a browser would turn into another host", () => {
    // Browsers strip tabs and newlines, so each of these resolves to https://evil.example/.
    for (const candidate of ["/\t/evil.example", "/\n/evil.example", "/\r\n/evil.example"]) {
      expect(new URL(safeNextPath(candidate), "https://app.example").origin).toBe("https://app.example");
    }
    expect(safeNextPath("/\t/evil.example")).toBe("/");
  });

  it("never loops back onto the wall or the login page", () => {
    expect(safeNextPath("/mfa")).toBe("/");
    expect(safeNextPath("/mfa?next=%2F")).toBe("/");
    expect(safeNextPath("/login")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
  });
});

describe("mfaRedirectPath", () => {
  it("omits next for the root and encodes everything else", () => {
    expect(mfaRedirectPath("/")).toBe("/mfa");
    expect(mfaRedirectPath(null)).toBe("/mfa");
    expect(mfaRedirectPath("/settings?x=1")).toBe("/mfa?next=%2Fsettings%3Fx%3D1");
  });
});

describe("MfaStepUpRequiredError", () => {
  it("carries a machine-readable code for the client", () => {
    expect(new MfaStepUpRequiredError("mfa_step_up").code).toBe("mfa_step_up");
    expect(new MfaStepUpRequiredError("mfa_required").message).toMatch(/passkey/i);
  });
});

describe("resolveSession with the inactivity lock", () => {
  const now = Date.now();
  const minute = 60_000;
  const dbUser = { id: "u1", email: "a@b.c", tokenVersion: 1, _count: { webAuthnCredentials: 0 }, totpCredential: null };
  const withLock = (changedAt: number) => ({
    ...dbUser,
    inactivityLock: { minutes: 15, warningSeconds: 60, updatedAt: new Date(changedAt) },
  });
  /** The signed "last active" cookie the page's reports leave, or none. */
  const reported = (payload: { sub: string; sid: string; at: number } | null) =>
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) => (payload && name === activityCookieName() ? { name, value: signPayload("activity", payload) } : undefined),
    } as unknown as Awaited<ReturnType<typeof cookies>>);

  beforeEach(() => {
    vi.clearAllMocks();
    // Signed in an hour ago; the lock has been on for two.
    getServerSession.mockResolvedValue({ user: { id: "u1", tokenVersion: 1, sid: "s1", authAt: now - 60 * minute } });
    findUnique.mockResolvedValue(withLock(now - 120 * minute));
  });

  it("refuses a login idle past the limit, like a revoked one, so its cookies are cleared", async () => {
    reported({ sub: "u1", sid: "s1", at: now - 20 * minute });
    expect(await resolveSession()).toEqual({ status: "stale", reason: "idle" });
    await expect(requireSessionUser()).rejects.toThrow(`REDIRECT:${STALE_SESSION_PATH}`);
  });

  it("keeps a login the page reported in use within the limit", async () => {
    reported({ sub: "u1", sid: "s1", at: now - 10 * minute });
    expect((await resolveSession()).status).toBe("ok");
  });

  it("does not count activity reported for another login", async () => {
    reported({ sub: "u1", sid: "an-earlier-login", at: now - minute });
    expect(await resolveSession()).toEqual({ status: "stale", reason: "idle" });
  });

  it("gives every login the full time from when the lock was turned on", async () => {
    reported(null);
    findUnique.mockResolvedValue(withLock(now - minute));
    expect((await resolveSession()).status).toBe("ok");
  });

  it("leaves an old login alone while the lock is off", async () => {
    reported(null);
    findUnique.mockResolvedValue({ ...dbUser, inactivityLock: null });
    expect((await resolveSession()).status).toBe("ok");
  });
});
