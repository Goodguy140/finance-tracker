import { describe, expect, it } from "vitest";
import { __authProxyInternals, config } from "./proxy";

describe("auth proxy path rules", () => {
  it("does not skip synthetic forwarded headers for csrf endpoint", () => {
    expect(__authProxyInternals.skipSyntheticForwardedForPath("/api/auth/csrf")).toBe(false);
  });

  it("still skips readonly provider/session endpoints", () => {
    expect(__authProxyInternals.skipSyntheticForwardedForPath("/api/auth/providers")).toBe(true);
    expect(__authProxyInternals.skipSyntheticForwardedForPath("/api/auth/session")).toBe(true);
  });
});

describe("proxy matcher", () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it("excludes token-authenticated /api/v1 routes from the session gate", () => {
    expect(matcher.test("/api/v1/budgets")).toBe(false);
  });

  it("still guards normal app routes", () => {
    expect(matcher.test("/settings")).toBe(true);
    expect(matcher.test("/")).toBe(true);
  });

  it("keeps existing public exclusions", () => {
    expect(matcher.test("/api/health")).toBe(false);
  });

  it("lets Plaid reach the signature-checked webhook, and nothing next to it", () => {
    expect(matcher.test("/api/plaid/webhook")).toBe(false);
    expect(matcher.test("/api/plaid/webhooks")).toBe(true);
    expect(matcher.test("/api/plaid/webhook/extra")).toBe(true);
    expect(matcher.test("/api/plaid")).toBe(true);
  });

  it("lets Apple fetch the app-site association file, and nothing beside it", () => {
    expect(matcher.test("/.well-known/apple-app-site-association")).toBe(false);
    expect(matcher.test("/.well-known/apple-app-site-association.json")).toBe(true);
    expect(matcher.test("/.well-known/other")).toBe(true);
  });

  it("lets a bank's sign-in return to the phone app signed out, and nothing beside it", () => {
    expect(matcher.test("/plaid/oauth")).toBe(false);
    expect(matcher.test("/plaid/oauth/x")).toBe(true);
    expect(matcher.test("/plaid")).toBe(true);
  });

  it("lets an AI app reach the token endpoint and sign-in metadata, but not the consent page", () => {
    expect(matcher.test("/api/oauth/token")).toBe(false);
    expect(matcher.test("/.well-known/oauth-authorization-server")).toBe(false);
    expect(matcher.test("/api/oauth/token/x")).toBe(true);
    expect(matcher.test("/api/oauth")).toBe(true);
    expect(matcher.test("/.well-known/oauth-authorization-server/x")).toBe(true);
    expect(matcher.test("/oauth/authorize")).toBe(true);
  });

  it("lets an AI app call the connector and read its resource metadata, and nothing beside them", () => {
    expect(matcher.test("/api/mcp")).toBe(false);
    expect(matcher.test("/.well-known/oauth-protected-resource")).toBe(false);
    expect(matcher.test("/.well-known/oauth-protected-resource/api/mcp")).toBe(false);
    expect(matcher.test("/api/mcp/x")).toBe(true);
    expect(matcher.test("/api/mcpx")).toBe(true);
    expect(matcher.test("/.well-known/oauth-protected-resource/x")).toBe(true);
    expect(matcher.test("/.well-known/oauth-protected-resource/api/mcp/x")).toBe(true);
  });

  it("lets calendar apps fetch a calendar feed link, and nothing beside it", () => {
    expect(matcher.test("/api/calendar/cal_abc.ics")).toBe(false);
    expect(matcher.test("/api/calendar")).toBe(true);
    expect(matcher.test("/api/calendars/x")).toBe(true);
  });

  it("leaves the PWA files public so a signed-out device can install the app", () => {
    for (const path of [
      "/manifest.webmanifest",
      "/sw.js",
      "/icons/icon-192.png",
      "/icons/maskable-512.png",
      "/icon.svg",
      "/apple-icon.png",
      "/offline",
    ]) {
      expect(matcher.test(path), path).toBe(false);
    }
  });

  it("anchors the PWA exclusions so look-alike paths stay guarded", () => {
    expect(matcher.test("/offline-data")).toBe(true);
    expect(matcher.test("/sw.jsx")).toBe(true);
    expect(matcher.test("/manifest.webmanifest.bak")).toBe(true);
  });
});

describe("public path classification", () => {
  const classify = __authProxyInternals.classifyPublicPath;

  it("matches whole path segments only", () => {
    expect(classify("/login")).toBe("signed-out-only");
    expect(classify("/login/")).toBe("signed-out-only");
    expect(classify("/loginfoo")).toBe("protected");
    expect(classify("/signup")).toBe("signed-out-only");
  });

  it("keeps the password-reset pages reachable with a session", () => {
    expect(classify("/forgot-password")).toBe("public");
    expect(classify("/reset-password")).toBe("public");
  });

  it("treats everything else as protected", () => {
    expect(classify("/")).toBe("protected");
    expect(classify("/settings")).toBe("protected");
    expect(classify("/api/backup/export/me")).toBe("protected");
  });
});

describe("signed-out redirect", () => {
  const signInPath = __authProxyInternals.signInRedirectPath;

  it("sends the phone app's sign-in page to /login and back again", () => {
    expect(signInPath("/app/authorize", "?code_challenge=abc&state=s1")).toBe(
      `/login?next=${encodeURIComponent("/app/authorize?code_challenge=abc&state=s1")}`,
    );
  });

  it("sends an AI app's sign-in page to /login and back again", () => {
    expect(signInPath("/oauth/authorize", "?client_id=x&state=s1")).toBe(
      `/login?next=${encodeURIComponent("/oauth/authorize?client_id=x&state=s1")}`,
    );
  });

  it("keeps every other path on the plain login page", () => {
    expect(signInPath("/", "")).toBe("/login");
    expect(signInPath("/settings", "?x=1")).toBe("/login");
    expect(signInPath("/apples", "")).toBe("/login");
    expect(signInPath("/oauthx", "")).toBe("/login");
  });
});
