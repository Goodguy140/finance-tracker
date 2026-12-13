import type { PrismaClient } from "@prisma/client";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { clearRateLimit, enforceSlidingWindowRateLimit, RateLimitExceededError } from "@/lib/rate-limit";
import { verifyTotpForUser } from "@/lib/totp-credentials";
import { verifyAuthentication } from "@/lib/webauthn";

/**
 * "Confirm it's you" from the phone app, for what the website asks it before: adding a passkey,
 * minting a token, letting an AI app make changes, the AI apps switch for the whole server.
 *
 * A stolen device token must not be enough on its own, so each such request carries a fresh
 * proof: Face ID with one of the account's passkeys (a challenge from `POST
 * /api/v1/app/step-up/options`, signed on the phone), or a code from its authenticator app. The
 * app never sees a password, so an account with neither does these on the website.
 */

export type AppProofKind = "face-id" | "code";

/** The second factors an account has, which decide what the phone may offer. */
export type AppFactors = { passkeys: number; totp: boolean };

/** What the phone asks for first; null when the account has no second factor. */
export function proofNeeded(factors: AppFactors): AppProofKind | null {
  if (factors.passkeys > 0) return "face-id";
  if (factors.totp) return "code";
  return null;
}

export async function factorsOf(db: PrismaClient, userId: string): Promise<AppFactors> {
  const [passkeys, totp] = await Promise.all([
    db.webAuthnCredential.count({ where: { userId } }),
    db.totpCredential.count({ where: { userId } }),
  ]);
  return { passkeys, totp: totp > 0 };
}

export type AppProof = {
  stepUp?: { challengeId: string; response: AuthenticationResponseJSON };
  code?: string;
};

/** Reads `{ stepUp?, code? }` from a request body; anything else is no proof at all. */
export function readProof(body: unknown): AppProof {
  const fields = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const proof: AppProof = {};
  const stepUp = fields.stepUp as Record<string, unknown> | undefined;
  if (stepUp && typeof stepUp === "object" && typeof stepUp.challengeId === "string" && stepUp.response && typeof stepUp.response === "object") {
    proof.stepUp = { challengeId: stepUp.challengeId, response: stepUp.response as AuthenticationResponseJSON };
  }
  if (typeof fields.code === "string") proof.code = fields.code.replace(/\s/g, "");
  return proof;
}

export type AppIdentityDeps = {
  db: PrismaClient;
  /** The passkey check; resolves when the assertion is this user's, fresh and verified. */
  verifyStepUp?: (userId: string, stepUp: NonNullable<AppProof["stepUp"]>) => Promise<boolean>;
  verifyCode?: (userId: string, code: string) => Promise<boolean>;
};

export type AppIdentityFailure = { ok: false; status: 400 | 401 | 403 | 429; error: string };

const CODE_MAX_PER_USER = 10;
const CODE_WINDOW_MS = 15 * 60 * 1000;

async function defaultVerifyStepUp(userId: string, stepUp: NonNullable<AppProof["stepUp"]>): Promise<boolean> {
  try {
    await verifyAuthentication({ ...stepUp, purpose: "authenticate", expectedUserId: userId });
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks the proof against the factors the account has: either one will do, as on the website.
 * Authenticator codes share one attempt budget per user, whatever they were for.
 * `noFactor` is what to say to an account with neither, which is sent to the website.
 */
export async function confirmAppIdentity(
  deps: AppIdentityDeps,
  userId: string,
  proof: AppProof,
  noFactor: string,
): Promise<{ ok: true } | AppIdentityFailure> {
  const factors = await factorsOf(deps.db, userId);
  const needed = proofNeeded(factors);
  if (needed === null) return { ok: false, status: 403, error: noFactor };

  if (proof.stepUp && factors.passkeys > 0) {
    const confirmed = await (deps.verifyStepUp ?? defaultVerifyStepUp)(userId, proof.stepUp);
    if (!confirmed) return { ok: false, status: 401, error: "Face ID did not confirm it was you. Try again." };
    return { ok: true };
  }
  if (proof.code && factors.totp) {
    const key = `app-identity-code:${userId}`;
    try {
      await enforceSlidingWindowRateLimit(key, CODE_MAX_PER_USER, CODE_WINDOW_MS, "Too many attempts. Try again later.");
    } catch (err) {
      if (err instanceof RateLimitExceededError) return { ok: false, status: 429, error: err.message };
      throw err;
    }
    const verified = await (deps.verifyCode ?? ((id, code) => verifyTotpForUser(id, code)))(userId, proof.code);
    if (!verified) return { ok: false, status: 401, error: "That code didn't match. Check your authenticator app and try again." };
    await clearRateLimit(key);
    return { ok: true };
  }
  const error =
    factors.passkeys > 0 && factors.totp
      ? "Confirm it's you with Face ID or a code from your authenticator app."
      : factors.passkeys > 0
        ? "Confirm it's you with Face ID first."
        : "Enter the code from your authenticator app.";
  return { ok: false, status: 400, error };
}
