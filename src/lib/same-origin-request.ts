/**
 * For the few cookie-authenticated POST route handlers (server actions check this themselves):
 * refuses a request the browser says came from another site. Every current browser sends
 * `Sec-Fetch-Site`; without it the session cookie's SameSite=Lax already keeps a cross-site
 * POST from carrying the login.
 */
export function isSameOriginRequest(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site == null || site === "same-origin";
}
