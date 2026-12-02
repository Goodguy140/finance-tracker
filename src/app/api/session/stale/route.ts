import { NextResponse } from "next/server";
import { resolveSession } from "@/lib/session";
import { clearLoginCookies } from "@/lib/signed-out-response";

export const dynamic = "force-dynamic";

/**
 * GET /api/session/stale
 *
 * Landing spot for a login whose JWT still decodes but no longer maps to a live user
 * (see `resolveSession`). Server components cannot clear cookies, so they redirect here;
 * this drops every NextAuth session cookie and the passkey cookie, then sends the browser
 * to /login as a plain signed-out visitor. Nothing here trusts the token, so an anonymous
 * hit is harmless: it just ends up on /login too.
 */
export async function GET(request: Request) {
  // A GET any page can trigger with an <img>: a live login is sent home untouched, or this
  // route would be a one-line way for another site to sign people out.
  const resolution = await resolveSession();
  if (resolution.status === "ok") {
    return new NextResponse(null, { status: 303, headers: { Location: "/", "Cache-Control": "no-store" } });
  }
  // The login page says why when the inactivity lock ended the login.
  const location = resolution.status === "stale" && resolution.reason === "idle" ? "/login?signedOut=idle" : "/login";
  const response = NextResponse.redirect(new URL(location, request.url), 303);
  // A relative Location keeps the redirect on whatever public host the browser used,
  // rather than the loopback host a tunnel or reverse proxy may present to Node.
  response.headers.set("Location", location);
  response.headers.set("Cache-Control", "no-store");

  clearLoginCookies(response, request);
  return response;
}
