import { cookies } from "next/headers";
import { SESSION_MAX_AGE_S } from "@/lib/auth-constants";
import { mfaCookieSecure, readSignedPayload, signPayload } from "@/lib/mfa-session";

/**
 * When this login was last in use, for the inactivity lock (`src/lib/inactivity-lock.ts`).
 *
 * Sessions are stateless JWTs the app cannot rewrite, so the time lives in a second HMAC-signed
 * cookie, bound to the user and the login's `sid` like the passkey cookie: a cookie from another
 * login, or one edited to a later time, is ignored. The open page reports activity through
 * `POST /api/session/activity`, which re-stamps it; every tab of the browser shares it.
 */

export type ActivityPayload = { sub: string; sid: string; at: number };

export function activityCookieName(): string {
  return mfaCookieSecure() ? "__Host-last-active" : "last-active";
}

/** When the login was last active, if the cookie is authentic and belongs to this login. */
export function verifyActivityPayload(
  raw: string | undefined,
  opts: { sub: string; sid: string; now?: number; secret?: string },
): number | null {
  const payload = readSignedPayload<Partial<ActivityPayload>>("activity", raw, opts.secret);
  if (!payload) return null;
  const { sub, sid, at } = payload;
  if (sub !== opts.sub || sid !== opts.sid || typeof at !== "number") return null;
  if (at > (opts.now ?? Date.now()) + 60_000) return null;
  return at;
}

export async function readReportedActivityAt(params: { userId: string; sid: string }): Promise<number | null> {
  const store = await cookies();
  return verifyActivityPayload(store.get(activityCookieName())?.value, { sub: params.userId, sid: params.sid });
}

/** The set-cookie for "active at `at`". Route handlers set it on their response; actions use {@link stampActivity}. */
export function activityCookie(params: { userId: string; sid: string; at: number; secret?: string }) {
  const payload: ActivityPayload = { sub: params.userId, sid: params.sid, at: params.at };
  return {
    name: activityCookieName(),
    value: signPayload("activity", payload, params.secret),
    options: {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: mfaCookieSecure(),
      path: "/",
      maxAge: SESSION_MAX_AGE_S,
    },
  };
}

/** From a server action: this login is in use now. */
export async function stampActivity(params: { userId: string; sid: string }) {
  const store = await cookies();
  const cookie = activityCookie({ ...params, at: Date.now() });
  store.set(cookie.name, cookie.value, cookie.options);
}
