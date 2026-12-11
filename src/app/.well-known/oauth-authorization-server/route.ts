import { NextResponse } from "next/server";
import { authorizationServerMetadata } from "@/lib/mcp/config";
import { getMcpConnectorsEnabled } from "@/lib/ops-settings";

// The admin switch is read per request.
export const dynamic = "force-dynamic";

/**
 * GET /.well-known/oauth-authorization-server — RFC 8414 metadata for the AI connector's sign-in
 * (`src/lib/mcp/`). Public, outside the session gate (`src/proxy.ts`): Claude reads it from its
 * own servers, with no cookies. 404 while AI apps are turned off, so a server that never chose
 * the feature advertises nothing.
 */
export async function GET() {
  if (!(await getMcpConnectorsEnabled())) return new NextResponse(null, { status: 404 });
  return NextResponse.json(authorizationServerMetadata(), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
