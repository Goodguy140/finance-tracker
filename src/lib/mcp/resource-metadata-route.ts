import { NextResponse } from "next/server";
import { protectedResourceMetadata } from "@/lib/mcp/config";
import { getMcpConnectorsEnabled } from "@/lib/ops-settings";

/**
 * RFC 9728 protected resource metadata for `/api/mcp`, served at both well-known addresses
 * (`/.well-known/oauth-protected-resource` and `…/api/mcp`). Public: Claude reads it from its
 * own servers after the first 401. 404 while AI apps are turned off.
 */
export async function protectedResourceMetadataResponse(): Promise<NextResponse> {
  if (!(await getMcpConnectorsEnabled())) return new NextResponse(null, { status: 404 });
  return NextResponse.json(protectedResourceMetadata(), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
