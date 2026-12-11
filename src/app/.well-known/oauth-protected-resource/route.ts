import { protectedResourceMetadataResponse } from "@/lib/mcp/resource-metadata-route";

// The admin switch is read per request.
export const dynamic = "force-dynamic";

/** GET /.well-known/oauth-protected-resource — the AI connector's resource metadata (RFC 9728). */
export function GET() {
  return protectedResourceMetadataResponse();
}
