import { NextResponse } from "next/server";
import { parseActivityQuery } from "@/lib/api-v1/ai-connections";
import { authorizeAppDevice, NO_STORE } from "@/lib/api-v1/route-auth";
import { loadMcpActivity } from "@/lib/mcp/activity-data";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/app/ai/activity — the phone's AI activity screen: what each AI app did through the
 * connector, newest first. `?app=<connection or token id>` for one app, `?changes=1` for changes
 * only, `?before=<nextCursor>` for the next, older page. Device tokens only.
 */
export async function GET(request: Request) {
  const authorized = await authorizeAppDevice(request, "app-ai-activity");
  if (!authorized.ok) return authorized.response;
  const query = parseActivityQuery(new URL(request.url).searchParams);
  return NextResponse.json(await loadMcpActivity(prisma, authorized.auth.user.id, query), { headers: NO_STORE });
}
