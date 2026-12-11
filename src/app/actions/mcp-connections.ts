"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { MCP_AUTHORIZE_FIELDS, resolveMcpAuthorizeRequest } from "@/lib/mcp/authorize";
import { createMcpAuthCode, disconnectMcpConnection, grantedMcpScopes, mcpRedirectUrl } from "@/lib/mcp/oauth";
import { prisma } from "@/lib/prisma";
import { requireRecentIdentity } from "@/lib/recent-identity";
import { requireUser } from "@/lib/session";
import { formAction, formActionWithResult, getFormValue } from "./_helpers";

/**
 * "Allow" on `/oauth/authorize`. A connection lets an AI app read the account (and, when the
 * person ticked `allowChanges`, make the write tools' small changes) until it is disconnected,
 * so issuing one changes who can get in: it needs a recent "confirm it's you", like the phone
 * app's Allow (AGENTS.md → Security). Every check the page made is made again here, from the
 * posted request. Returns the address that hands the app its code.
 */
export const approveMcpConnectionAction = formActionWithResult(
  async (formData: FormData): Promise<{ ok: true; redirectUrl: string }> => {
    const { user } = await requireRecentIdentity();
    const query = Object.fromEntries(
      MCP_AUTHORIZE_FIELDS.filter((field) => formData.has(field)).map((field) => [field, getFormValue(formData, field)]),
    );
    const resolved = await resolveMcpAuthorizeRequest(query);
    if (resolved.status === "disabled") throw new Error("AI apps can't connect to this server right now.");
    if (resolved.status !== "ok") throw new Error(resolved.error);
    const { request } = resolved;
    const created = await createMcpAuthCode({
      userId: user.id,
      client: request.client,
      redirectUri: request.redirectUri,
      // The person's choice, not the app's request, decides whether changes are allowed.
      params: { ...request.params, scopes: grantedMcpScopes(getFormValue(formData, "allowChanges") === "1") },
    });
    if (!created.ok) throw new Error(created.error);
    return {
      ok: true,
      redirectUrl: mcpRedirectUrl(request.redirectUri, { code: created.code }, request.params.state, request.issuer),
    };
  },
);

/** Settings → Security → Connected AI apps: ends one connection. No step-up: it only takes access away. */
export const disconnectMcpConnectionAction = formAction(async (formData: FormData) => {
  const user = await requireUser();
  const connection = await disconnectMcpConnection({ userId: user.id, connectionId: getFormValue(formData, "connectionId") });
  if (!connection) throw new Error("That app is already disconnected.");
  await recordAuditLog(prisma, {
    userId: user.id,
    action: AUDIT_ACTIONS.mcp_disconnected,
    targetType: "mcp_connection",
    targetId: connection.id,
    metadata: { app: connection.clientHost, name: connection.clientName, by: "settings" },
    headers: await headers(),
  });
  revalidatePath("/settings/security");
});
