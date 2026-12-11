"use client";

import { useState, useSyncExternalStore } from "react";
import { approveMcpConnectionAction } from "@/app/actions/mcp-connections";
import { primaryBtnClass, secondaryBtnClass } from "@/components/forms/shared";
import { useConfirmIdentity } from "@/components/mfa/confirm-identity";
import { isActionFailure } from "@/lib/action-result";

const noopSubscribe = () => () => {};

export type McpConsentProps = {
  /** The host that names the app (`claude.ai`), and the name its document gives (`Claude`). */
  appHost: string;
  appName: string | null;
  /** The host the sign-in returns to; "this computer" for a loopback address. */
  returnHost: string;
  loopback: boolean;
  /** The app asked to make changes too, so "Also let it make changes" starts ticked. */
  askedForChanges: boolean;
  email: string;
  /** The query this page was opened with, posted back so the action checks it all again. */
  query: Record<string, string>;
  cancelUrl: string;
};

/**
 * The question on `/oauth/authorize`: let this AI app read your finances, or not, and whether
 * it may also make the write tools' small changes. That box is the person's to tick: it starts
 * ticked only when the app asked, and unticking it grants read alone.
 */
export function McpAuthorizeConsent({ appHost, appName, returnHost, loopback, askedForChanges, email, query, cancelUrl }: McpConsentProps) {
  const confirmIdentity = useConfirmIdentity();
  const [allowChanges, setAllowChanges] = useState(askedForChanges);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [returnUrl, setReturnUrl] = useState<string | null>(null);
  // Allow does nothing until the page is interactive; disabled until then, not a dead button.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const label = appName ? `${appName} (${appHost})` : appHost;

  async function allow() {
    setError(null);
    setPending(true);
    try {
      if (!(await confirmIdentity())) return;
      const formData = new FormData();
      for (const [key, value] of Object.entries(query)) formData.set(key, value);
      formData.set("allowChanges", allowChanges ? "1" : "0");
      const result = await approveMcpConnectionAction(formData);
      if (isActionFailure(result)) {
        setError(result.error);
        return;
      }
      setReturnUrl(result.redirectUrl);
      window.location.assign(result.redirectUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  if (returnUrl) {
    return (
      <div className="space-y-3 text-sm text-slate-300">
        <p>Done. Returning you to {appName ?? appHost}…</p>
        <p>
          If nothing happens,{" "}
          <a href={returnUrl} className="font-medium text-blue-300 underline hover:text-blue-200">
            continue
          </a>
          . The link works once, for the next minute.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-200">
        Let <strong className="text-slate-100">{label}</strong> {allowChanges ? "read and change" : "read"} the finances of{" "}
        <strong className="text-slate-100">{email}</strong>?
      </p>
      <div className="space-y-2 text-sm text-slate-400">
        <p>
          <span className="text-slate-300">It can see:</span> your transactions, budgets, accounts and balances, bills,
          reports, insights, goals and the bank review queue.
        </p>
        <label className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 text-slate-300">
          <input
            type="checkbox"
            name="allowChanges"
            checked={allowChanges}
            onChange={(event) => setAllowChanges(event.target.checked)}
            className="mt-1"
          />
          <span>
            Also let it make changes: add an entry (it waits in Needs review), change an entry&apos;s category, tags, note,
            title or date, add, link or ignore a bank row in your review queue (what it books waits in Needs review), post or
            skip a bill, add or change a recurring bill, pay or transfer (or pause it), add money to a savings goal, dismiss
            an insight and close a month.
          </span>
        </label>
        <p>
          <span className="text-slate-300">It can&apos;t:</span> {allowChanges ? "delete anything, change an entry's amount or account" : "change or delete anything"},
          {" "}connect or sync banks, change settings or how you sign in, or use admin controls. Whatever it reads
          becomes part of your chat with it.
        </p>
        <p>It stays connected until you disconnect it under Settings → Security, or it goes 30 days unused.</p>
      </div>
      <p className="text-xs text-slate-500">
        Returns you to <strong className="font-medium text-slate-300">{returnHost}</strong>
      </p>
      {loopback ? (
        <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-sm text-amber-100">
          This sign-in returns to a program on this computer, such as Claude Code. Only allow it if you just started it
          yourself.
        </p>
      ) : (
        <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-sm text-amber-100">
          Only allow this if you just chose to connect {appName ?? appHost} yourself.
        </p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={allow} disabled={pending || !hydrated} className={primaryBtnClass}>
          {pending ? "Connecting…" : "Allow"}
        </button>
        <a href={cancelUrl} className={`inline-flex items-center ${secondaryBtnClass}`}>
          Cancel
        </a>
      </div>
    </div>
  );
}
