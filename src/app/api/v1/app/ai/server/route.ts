import { NextResponse } from "next/server";
import { setAppAiServerSwitch } from "@/lib/api-v1/ai-connections";
import { apiError, authorizeAppDevice, NO_STORE, readJsonBody } from "@/lib/api-v1/route-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * PUT /api/v1/app/ai/server — `{ enabled, stepUp | code }`: Server admin → Integrations → AI
 * apps from the phone. Server admins only, with Face ID or an authenticator code either way;
 * off ends every connection on the server. Device tokens only.
 */
export async function PUT(request: Request) {
  const authorized = await authorizeAppDevice(request, "app-ai-server");
  if (!authorized.ok) return authorized.response;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const result = await setAppAiServerSwitch({ db: prisma }, authorized.auth.user, read.body, request.headers);
  if (!result.ok) return apiError(result.error, result.status);
  return NextResponse.json({ enabled: result.enabled, ended: result.ended }, { headers: NO_STORE });
}
