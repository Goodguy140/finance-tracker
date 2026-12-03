import { describe, expect, it } from "vitest";
import { signPayload } from "./mfa-session";
import { verifyActivityPayload } from "./inactivity-session";

const SECRET = "test-secret";
const opts = { sub: "u1", sid: "s1", now: 1_000_000, secret: SECRET };

describe("verifyActivityPayload", () => {
  it("reads the time from an authentic cookie for this login", () => {
    expect(verifyActivityPayload(signPayload("activity", { sub: "u1", sid: "s1", at: 999_000 }, SECRET), opts)).toBe(999_000);
  });

  it("ignores a cookie for another user or another login", () => {
    expect(verifyActivityPayload(signPayload("activity", { sub: "u2", sid: "s1", at: 999_000 }, SECRET), opts)).toBeNull();
    expect(verifyActivityPayload(signPayload("activity", { sub: "u1", sid: "s0", at: 999_000 }, SECRET), opts)).toBeNull();
  });

  it("ignores a time moved forward by hand, or signed for another purpose", () => {
    const [, mac] = signPayload("activity", { sub: "u1", sid: "s1", at: 999_000 }, SECRET).split(".");
    const later = Buffer.from(JSON.stringify({ sub: "u1", sid: "s1", at: 1_000_000 })).toString("base64url");
    expect(verifyActivityPayload(`${later}.${mac}`, opts)).toBeNull();
    expect(verifyActivityPayload(signPayload("reauth", { sub: "u1", sid: "s1", at: 999_000 }, SECRET), opts)).toBeNull();
    expect(verifyActivityPayload(signPayload("activity", { sub: "u1", sid: "s1", at: 2_000_000 }, SECRET), opts)).toBeNull();
  });
});
