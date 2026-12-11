import type { Metadata } from "next";
import { McpAuthorizeConsent } from "@/components/mcp-authorize-consent";
import { IdentityConfirmationProvider } from "@/components/mfa/confirm-identity";
import { MCP_AUTHORIZE_FIELDS, resolveMcpAuthorizeRequest } from "@/lib/mcp/authorize";
import { mcpScopesIncludeWrite } from "@/lib/mcp/oauth";
import { identityPromptFor } from "@/lib/recent-identity";
import { requireLoadedUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Connect an AI app · Finance Tracker" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Opened by an AI app such as Claude to connect to this account (`src/lib/mcp/oauth.ts`, step
 * 1). An ordinary signed-in page: signed out, the proxy sends it to /login with `next`, and a
 * pending second factor goes through /mfa, so every way of signing in works here unchanged.
 */
export default async function McpAuthorizePage({ searchParams }: { searchParams: SearchParams }) {
  const loaded = await requireLoadedUser();
  const query = await searchParams;
  const resolved = await resolveMcpAuthorizeRequest(query);

  return (
    <main className="mx-auto mt-20 w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-6 text-slate-100 shadow-xl backdrop-blur">
      <h1 className="mb-4 text-2xl font-semibold text-slate-100">Connect an AI app</h1>
      {resolved.status === "ok" ? (
        <IdentityConfirmationProvider prompt={await identityPromptFor(loaded)}>
          <McpAuthorizeConsent
            appHost={resolved.request.client.host}
            appName={resolved.request.client.name}
            returnHost={resolved.request.loopback ? "a program on this computer" : new URL(resolved.request.redirectUri).host}
            loopback={resolved.request.loopback}
            askedForChanges={mcpScopesIncludeWrite(resolved.request.params.scopes)}
            email={loaded.user.email}
            query={Object.fromEntries(
              MCP_AUTHORIZE_FIELDS.flatMap((field) => {
                const value = single(query[field]);
                return value === undefined ? [] : [[field, value]];
              }),
            )}
            cancelUrl={resolved.request.cancelUrl}
          />
        </IdentityConfirmationProvider>
      ) : (
        <div className="space-y-3">
          <p role="alert" className="rounded-lg border border-amber-800/80 bg-amber-950/40 px-3 py-2 text-sm text-amber-100">
            {resolved.status === "disabled"
              ? "AI apps can't connect to this server. A server admin can turn this on under Settings → Server admin → Integrations."
              : resolved.error}
          </p>
          {resolved.status === "invalid" ? (
            <a href={resolved.returnUrl} className="text-sm font-medium text-blue-300 underline hover:text-blue-200">
              Back to {resolved.appHost}
            </a>
          ) : null}
        </div>
      )}
    </main>
  );
}
