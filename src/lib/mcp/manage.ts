import type { McpConnection, PrismaClient } from "@prisma/client";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { disconnectMcpConnection, endAllMcpConnections, grantedMcpScopes, mcpScopesIncludeWrite } from "@/lib/mcp/oauth";
import { getOpsSettingsStatus, invalidateOpsSettingsCache, OPS_SETTING_KEYS } from "@/lib/ops-settings";
import { setServerSetting } from "@/lib/server-settings";

/**
 * Managing AI connections after they are made, shared by the website's Settings and the phone
 * app (`/api/v1/app/ai`), so both record the same audit rows:
 * - a person ends one of their connections, or lets it make changes or not;
 * - a server admin turns AI apps on or off for everyone.
 *
 * None of these checks who is asking beyond the owner: the callers confirm it's you where the
 * change gives access (letting an app make changes, the admin switch), and nothing is asked to
 * take access away.
 */

/** Where a connection hands its codes back, as Settings shows it: claude.ai, or Claude Code on a computer. */
export function mcpReturnsTo(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    return url.protocol === "http:" ? "a program on that computer" : url.host;
  } catch {
    return "unknown";
  }
}

/** "Read only", or "Read and change" for a connection the person let make changes. */
export function mcpAccessLabel(scopes: string): "Read only" | "Read and change" {
  return mcpScopesIncludeWrite(scopes.split(" ")) ? "Read and change" : "Read only";
}

type Who = { userId: string; by: "settings" | "app"; headers?: Headers };

/** Ends one of the user's connections, with its audit row. Null when it was already gone. */
export async function endMcpConnection(
  db: PrismaClient,
  input: Who & { connectionId: string },
): Promise<McpConnection | null> {
  const connection = await disconnectMcpConnection({ userId: input.userId, connectionId: input.connectionId }, db);
  if (!connection) return null;
  await recordAuditLog(db, {
    userId: input.userId,
    action: AUDIT_ACTIONS.mcp_disconnected,
    targetType: "mcp_connection",
    targetId: connection.id,
    metadata: { app: connection.clientHost, name: connection.clientName, by: input.by },
    headers: input.headers,
  });
  return connection;
}

/**
 * Lets one of the user's connections make changes (the write tools), or stops it. The scopes
 * are read from the row on every call to `/api/mcp`, so it takes effect at the app's next call
 * without reconnecting. A connection stopped here that tries a change is sent back to the Allow
 * page, as one allowed only to read always is. Null when the connection is not the user's.
 */
export async function setMcpConnectionChanges(
  db: PrismaClient,
  input: Who & { connectionId: string; allow: boolean },
): Promise<McpConnection | null> {
  const connection = await db.mcpConnection.findFirst({ where: { id: input.connectionId, userId: input.userId } });
  if (!connection) return null;
  const scopes = grantedMcpScopes(input.allow).join(" ");
  if (scopes === connection.scopes) return connection;
  const updated = await db.mcpConnection.update({ where: { id: connection.id }, data: { scopes } });
  await recordAuditLog(db, {
    userId: input.userId,
    action: AUDIT_ACTIONS.mcp_access_changed,
    targetType: "mcp_connection",
    targetId: connection.id,
    metadata: { app: connection.clientHost, name: connection.clientName, changes: input.allow, by: input.by },
    headers: input.headers,
  });
  return updated;
}

export type McpSwitchResult = { ok: true; enabled: boolean; ended: number } | { ok: false; error: string };

/**
 * The server admin's AI apps switch (Server admin → Integrations). Off ends every connection
 * and pending code, so switching it back on revives none. `MCP_CONNECTORS` on the server
 * decides outright when set, and then nothing is written.
 */
export async function setMcpConnectorsSwitch(db: PrismaClient, input: Who & { on: boolean }): Promise<McpSwitchResult> {
  const before = (await getOpsSettingsStatus(db)).mcpConnectors;
  if (before.source === "environment") {
    return { ok: false, error: `${before.envName} is set on the server, so AI apps are switched on or off there.` };
  }
  await setServerSetting(OPS_SETTING_KEYS.mcpConnectors, input.on ? "true" : "false", input.userId, db);
  invalidateOpsSettingsCache();
  const ended = input.on ? 0 : await endAllMcpConnections(db);
  // Written last, as every admin settings change is, so anything waiting on it sees the rest done.
  await recordAuditLog(db, {
    userId: input.userId,
    action: AUDIT_ACTIONS.admin_ops_settings_updated,
    metadata: {
      section: "integrations",
      changes: [{ setting: "mcpConnectors", from: before.value, to: input.on ? "true" : "false" }],
      skippedEnvPinned: [],
      by: input.by,
      ...(ended > 0 ? { connectionsEnded: ended } : {}),
    },
    headers: input.headers,
  });
  return { ok: true, enabled: input.on, ended };
}
