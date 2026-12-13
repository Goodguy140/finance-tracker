import { NextResponse } from "next/server";
import { createAppAiToken } from "@/lib/api-v1/ai-connections";
import { apiError, authorizeAppDevice, NO_STORE, readJsonBody } from "@/lib/api-v1/route-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/app/ai/tokens — `{ name, canChange, expiresInDays, stepUp | code }`: a personal
 * access token for Claude Code (`mcp:read`, plus `mcp:write` when it may make changes), answered
 * once with the `claude mcp add` command that uses it. Device tokens only.
 */
export async function POST(request: Request) {
  const authorized = await authorizeAppDevice(request, "app-ai-write");
  if (!authorized.ok) return authorized.response;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const result = await createAppAiToken({ db: prisma }, authorized.auth.user.id, read.body, request.headers);
  if (!result.ok) return apiError(result.error, result.status);
  return NextResponse.json(
    { token: result.token, secret: result.secret, command: result.command, enabled: result.enabled },
    { status: 201, headers: NO_STORE },
  );
}
