import type { PrismaClient } from "@prisma/client";
import { generateApiToken } from "@/lib/api-token";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";

/**
 * Making and revoking personal access tokens, shared by Settings → Developer and the phone app's
 * Claude Code tokens (`/api/v1/app/ai/tokens`). Callers check who is asking: minting one needs a
 * fresh second factor on either; revoking only takes access away.
 */

/** Max active (non-revoked) tokens per user — keeps the attack surface small. */
export const MAX_ACTIVE_TOKENS = 20;

/**
 * Tokens used to be created with no `expiresAt` at all, so a value leaked into a shell
 * history or a dashboard config stayed valid forever unless someone remembered to revoke
 * it. `authenticateApiToken` has always honoured the column; only the create path was
 * missing. "never" remains selectable for unattended integrations.
 */
export function expiryDateFromChoice(choice: string, now = Date.now()): Date | null {
  if (choice === "never") return null;
  const days = Number.parseInt(choice, 10);
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(now + days * 24 * 60 * 60 * 1000);
}

export type CreatedToken = { ok: true; id: string; raw: string; name: string; prefix: string; expiresAt: Date | null };

/** A new token for `userId`, its raw value returned **once** (only its hash is kept). */
export async function createPersonalAccessToken(
  db: PrismaClient,
  input: { userId: string; name: string; scopes: string[]; expiresInDays: string; headers?: Headers; by?: "app" },
): Promise<CreatedToken | { ok: false; error: string }> {
  const activeCount = await db.personalAccessToken.count({ where: { userId: input.userId, revokedAt: null } });
  if (activeCount >= MAX_ACTIVE_TOKENS) {
    return { ok: false, error: `Token limit reached (${MAX_ACTIVE_TOKENS}). Revoke an unused token first.` };
  }
  const { raw, hash, prefix } = generateApiToken();
  const expiresAt = expiryDateFromChoice(input.expiresInDays);
  const created = await db.personalAccessToken.create({
    data: { userId: input.userId, name: input.name, tokenHash: hash, tokenPrefix: prefix, scopes: input.scopes.join(","), expiresAt },
    select: { id: true },
  });
  await recordAuditLog(db, {
    userId: input.userId,
    action: AUDIT_ACTIONS.api_token_created,
    targetType: "personal_access_token",
    targetId: created.id,
    metadata: { name: input.name, scopes: input.scopes, expiresInDays: input.expiresInDays, ...(input.by ? { by: input.by } : {}) },
    headers: input.headers,
  });
  return { ok: true, id: created.id, raw, name: input.name, prefix, expiresAt };
}

/**
 * Revokes one of the user's live tokens. `onlyScopes` narrows it to tokens holding one of them,
 * so a caller that lists only some tokens can only revoke what it lists. False when there was
 * no such token.
 */
export async function revokePersonalAccessToken(
  db: PrismaClient,
  input: { userId: string; tokenId: string; headers?: Headers; by?: "app"; onlyScopes?: readonly string[] },
): Promise<boolean> {
  const existing = await db.personalAccessToken.findFirst({
    where: { id: input.tokenId, userId: input.userId, revokedAt: null },
    select: { id: true, name: true, scopes: true },
  });
  if (!existing) return false;
  if (input.onlyScopes && !existing.scopes.split(",").some((s) => input.onlyScopes!.includes(s.trim()))) return false;
  await db.personalAccessToken.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
  await recordAuditLog(db, {
    userId: input.userId,
    action: AUDIT_ACTIONS.api_token_revoked,
    targetType: "personal_access_token",
    targetId: existing.id,
    metadata: { name: existing.name, ...(input.by ? { by: input.by } : {}) },
    headers: input.headers,
  });
  return true;
}
