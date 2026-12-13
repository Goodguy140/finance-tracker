"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { API_SCOPES } from "@/lib/api-token";
import { mcpResourceUrl } from "@/lib/mcp/config";
import { getMcpConnectorsEnabled } from "@/lib/ops-settings";
import { createPersonalAccessToken, revokePersonalAccessToken } from "@/lib/personal-access-tokens";
import { prisma } from "@/lib/prisma";
import { MfaStepUpRequiredError, requireFreshMfa, requireUser, type MfaStepUpCode } from "@/lib/session";
import { createApiTokenSchema, revokeApiTokenSchema } from "@/lib/validation";
import {
  getFormValue,
  formAction,
} from "./_helpers";

export type CreateApiTokenState =
  | { ok: null }
  | {
      ok: true;
      token: string;
      name: string;
      prefix: string;
      /** For a token given the AI connector: its address, and whether an admin has it switched on. */
      mcp: { url: string; enabled: boolean } | null;
    }
  | { ok: false; error: string; code?: MfaStepUpCode };

/**
 * Creates a personal access token and returns the raw value **once**.
 * Designed for `useActionState` — the raw token is never stored or re-fetchable.
 */
export async function createApiTokenAction(
  _prev: CreateApiTokenState,
  formData: FormData,
): Promise<CreateApiTokenState> {
  const user = await requireUser();
  // A token is a standing credential for an external app, so minting one is gated on a
  // passkey assertion from the last few minutes — the same bar as linking an SSO account.
  try {
    await requireFreshMfa();
  } catch (err) {
    if (err instanceof MfaStepUpRequiredError) return { ok: false, error: err.message, code: err.code };
    throw err;
  }
  const parsed = createApiTokenSchema.safeParse({
    name: getFormValue(formData, "name"),
    // Older forms post no scopes at all; those tokens were always budgets-only.
    scopes: formData.getAll("scopes").map(String).length ? formData.getAll("scopes").map(String) : ["budgets:read"],
    expiresInDays: getFormValue(formData, "expiresInDays") || undefined,
  });
  if (!parsed.success) {
    return { ok: false, error: "Enter a name (1–60 characters) for the token and pick what it may do." };
  }

  const created = await createPersonalAccessToken(prisma, {
    userId: user.id,
    name: parsed.data.name,
    scopes: parsed.data.scopes,
    expiresInDays: parsed.data.expiresInDays,
    headers: await headers(),
  });
  if (!created.ok) return { ok: false, error: created.error };

  revalidatePath("/settings", "layout");
  const forClaude = parsed.data.scopes.some((scope) => scope === API_SCOPES.mcpRead || scope === API_SCOPES.mcpWrite);
  return {
    ok: true,
    token: created.raw,
    name: created.name,
    prefix: created.prefix,
    mcp: forClaude ? { url: mcpResourceUrl(), enabled: await getMcpConnectorsEnabled() } : null,
  };
}

export const revokeApiTokenAction = formAction(async (formData: FormData) => {
  const user = await requireUser();
  const parsed = revokeApiTokenSchema.parse({ tokenId: getFormValue(formData, "tokenId") });
  const revoked = await revokePersonalAccessToken(prisma, { userId: user.id, tokenId: parsed.tokenId, headers: await headers() });
  if (!revoked) throw new Error("Token not found.");
  revalidatePath("/settings", "layout");
});
