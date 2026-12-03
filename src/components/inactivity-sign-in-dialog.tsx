"use client";

import { useId, useState } from "react";
import { LoginForm } from "@/components/forms/auth-forms";
import { MfaVerify } from "@/components/mfa/mfa-verify";
import { describeLockMinutes, type InactivityStatus } from "@/lib/inactivity-lock";
import { fetchInactivityStatus, type LockedAs } from "./inactivity-lock";

/**
 * The inactivity lock's dialog over the blurred page: the same ways back in as /login (password,
 * passkey, SSO), then the second factor when the account has one, all without leaving the page.
 * SSO alone leaves for the provider and comes back to this address.
 */
export function InactivitySignInDialog({
  lockedAs,
  ready,
  minutes,
  onUnlocked,
}: {
  lockedAs: LockedAs;
  /** False until this browser's sign-out has landed, so it cannot undo the new sign-in. */
  ready: boolean;
  minutes: number | null;
  onUnlocked: (status: InactivityStatus) => void;
}) {
  const titleId = useId();
  const [mfa, setMfa] = useState<{ email: string; pending: NonNullable<InactivityStatus["mfaPending"]> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = `${window.location.pathname}${window.location.search}`;

  /** After any sign-in: the second factor if it is still owed, otherwise back to the page. */
  const continueSignedIn = async () => {
    setError(null);
    const result = await fetchInactivityStatus();
    if (result.kind !== "ok") {
      setError("That sign-in did not go through. Try again.");
      return;
    }
    if (result.status.mfaPending) {
      setMfa({ email: result.status.email, pending: result.status.mfaPending });
      return;
    }
    onUnlocked(result.status);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="w-full max-w-md space-y-4 rounded-2xl border border-slate-700 bg-slate-900/95 p-6 text-slate-100 shadow-2xl"
    >
      <div className="space-y-1">
        <h2 id={titleId} className="text-xl font-semibold">
          {mfa ? "Confirm it’s you" : "Signed out for inactivity"}
        </h2>
        {mfa ? null : (
          <p className="text-sm text-slate-400">
            {minutes != null ? `There was no activity for ${describeLockMinutes(minutes)}` : "There was no activity for a while"}, so
            you were signed out. Sign in again to carry on where you left off.
          </p>
        )}
      </div>
      {error ? (
        <p role="alert" className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-sm text-red-100">
          {error}
        </p>
      ) : null}
      {mfa ? (
        <MfaVerify
          next={here}
          email={mfa.email}
          factors={mfa.pending.factors}
          recoveryCodesRemaining={mfa.pending.recoveryCodesRemaining}
          onVerified={() => void continueSignedIn()}
        />
      ) : ready ? (
        <LoginForm
          passwordLoginDisabled={lockedAs.passwordLoginDisabled}
          callbackPath={here}
          defaultEmail={lockedAs.email}
          onSignedIn={continueSignedIn}
        />
      ) : (
        <p className="text-sm text-slate-400" role="status">
          Signing out…
        </p>
      )}
      {mfa ? null : (
        <p className="border-t border-slate-800/80 pt-3 text-sm text-slate-400">
          Not {lockedAs.email}?{" "}
          <button
            type="button"
            disabled={!ready}
            // A full load: the page underneath belongs to the account being left.
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
            onClick={() => window.location.assign("/login")}
            className="font-medium text-blue-300 underline-offset-4 hover:text-blue-200 hover:underline"
          >
            Sign in as someone else
          </button>
        </p>
      )}
    </div>
  );
}
