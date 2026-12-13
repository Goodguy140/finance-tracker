import { NextResponse } from "next/server";
import { revokeAppAiToken } from "@/lib/api-v1/ai-connections";
import { apiError, authorizeAppDevice, NO_STORE } from "@/lib/api-v1/route-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** DELETE /api/v1/app/ai/tokens/:id — revokes a Claude Code token. Device tokens only. */
export async function DELETE(request: Request, { params }: Params) {
  const authorized = await authorizeAppDevice(request, "app-ai-write");
  if (!authorized.ok) return authorized.response;
  const result = await revokeAppAiToken(prisma, authorized.auth.user.id, (await params).id, request.headers);
  if (!result.ok) return apiError(result.error, result.status);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
