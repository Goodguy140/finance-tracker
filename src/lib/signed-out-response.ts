import type { NextResponse } from "next/server";
import { activityCookieName } from "@/lib/inactivity-session";
import { mfaCookieName, mfaCookieSecure, reauthCookieName } from "@/lib/mfa-session";
import { cookieNamesInHeader, expiredSessionCookies, sessionCookieNamesToClear } from "@/lib/stale-session";

/**
 * Expires everything that makes this browser signed in: the NextAuth session cookie (and its
 * chunks), and the cookies bound to that login (passkey check, re-entered password, last
 * activity). Each of those is inert without the session anyway; this just leaves nothing behind.
 */
export function clearLoginCookies(response: NextResponse, request: Request): void {
  for (const cookie of expiredSessionCookies(sessionCookieNamesToClear(cookieNamesInHeader(request.headers.get("cookie"))))) {
    response.cookies.set(cookie.name, cookie.value, cookie.options);
  }
  for (const name of [mfaCookieName(), reauthCookieName(), activityCookieName()]) {
    response.cookies.set(name, "", { httpOnly: true, sameSite: "lax", secure: mfaCookieSecure(), path: "/", maxAge: 0 });
  }
}
