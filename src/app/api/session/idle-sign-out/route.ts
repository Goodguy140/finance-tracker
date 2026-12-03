import { NextResponse } from "next/server";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { prisma } from "@/lib/prisma";
import { isSameOriginRequest } from "@/lib/same-origin-request";
import { resolveSession } from "@/lib/session";
import { clearLoginCookies } from "@/lib/signed-out-response";

export const dynamic = "force-dynamic";

/**
 * POST /api/session/idle-sign-out
 *
 * The inactivity lock's time ran out on the open page: sign this browser out now, rather than
 * leave the cookie for the server to refuse a minute later. The page then blurs itself behind
 * the sign-in dialog. Recorded as a sign-out with the reason, so the audit log tells it apart
 * from "Log out".
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-site request refused." }, { status: 403 });
  const resolution = await resolveSession();
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  clearLoginCookies(response, request);
  if (resolution.status === "ok") {
    await recordAuditLog(prisma, {
      userId: resolution.loaded.user.id,
      action: AUDIT_ACTIONS.user_logout,
      metadata: { reason: "inactivity" },
      headers: request.headers,
    });
  }
  return response;
}
