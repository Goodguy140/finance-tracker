import { handleMcpRequest } from "@/lib/mcp/server";

// Called by Claude's servers with an `ftm_` bearer token and no cookies; never cached.
export const dynamic = "force-dynamic";

/**
 * /api/mcp — the AI connector (Model Context Protocol over HTTP, stateless). Outside the
 * session gate (`src/proxy.ts`); the access token is the whole of its authentication
 * (`src/lib/mcp/server.ts`). GET and DELETE, the 2025 protocol's session streams, answer 405.
 */
export function POST(request: Request) {
  return handleMcpRequest(request);
}

export function GET(request: Request) {
  return handleMcpRequest(request);
}

export function DELETE(request: Request) {
  return handleMcpRequest(request);
}
