import { NextResponse } from "next/server";
import { endAppAiConnection, setAppAiConnectionChanges } from "@/lib/api-v1/ai-connections";
import { apiError, authorizeAppDevice, NO_STORE, readJsonBody } from "@/lib/api-v1/route-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * PATCH /api/v1/app/ai/connections/:id — `{ canChange: false }` stops a connected app making
 * changes; `{ canChange: true, stepUp | code }` lets it, once Face ID or an authenticator code
 * confirms it's you. Device tokens only.
 */
export async function PATCH(request: Request, { params }: Params) {
  const authorized = await authorizeAppDevice(request, "app-ai-write");
  if (!authorized.ok) return authorized.response;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const result = await setAppAiConnectionChanges({ db: prisma }, authorized.auth.user.id, (await params).id, read.body, request.headers);
  if (!result.ok) return apiError(result.error, result.status);
  return NextResponse.json({ canChange: result.canChange }, { headers: NO_STORE });
}

/** DELETE /api/v1/app/ai/connections/:id — Disconnect: the app's tokens stop working at once. Device tokens only. */
export async function DELETE(request: Request, { params }: Params) {
  const authorized = await authorizeAppDevice(request, "app-ai-write");
  if (!authorized.ok) return authorized.response;
  const result = await endAppAiConnection(prisma, authorized.auth.user.id, (await params).id, request.headers);
  if (!result.ok) return apiError(result.error, result.status);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
