import { protectedResourceMetadataResponse } from "@/lib/mcp/resource-metadata-route";

// The admin switch is read per request.
export const dynamic = "force-dynamic";

/**
 * GET /.well-known/oauth-protected-resource/api/mcp — the same metadata at the address RFC 9728
 * derives from the resource URL, which `/api/mcp`'s 401 names in `resource_metadata`.
 */
export function GET() {
  return protectedResourceMetadataResponse();
}
