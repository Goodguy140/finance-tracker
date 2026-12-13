import { NextResponse } from "next/server";
import { loadAppAi } from "@/lib/api-v1/ai-connections";
import { authorizeAppDevice, NO_STORE } from "@/lib/api-v1/route-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/app/ai — the phone's AI apps screen: whether AI apps are on, the connector
 * address, the account's connected apps and Claude Code tokens, what confirming it's you can use,
 * and for a server admin the switch for everyone. Device tokens only.
 */
export async function GET(request: Request) {
  const authorized = await authorizeAppDevice(request, "app-ai");
  if (!authorized.ok) return authorized.response;
  return NextResponse.json(await loadAppAi(prisma, authorized.auth.user), { headers: NO_STORE });
}
