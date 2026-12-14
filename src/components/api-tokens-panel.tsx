"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { ServerActionForm } from "@/components/server-action-form";
import { createApiTokenAction, type CreateApiTokenState } from "@/app/actions/api-tokens";
import { revokeApiTokenAction } from "@/app/actions";
import { inputClass, primaryBtnClass, secondaryBtnClass } from "@/components/forms/shared";
import { useStepUp } from "@/components/mfa/second-factor";
import { claudeCodeCommand } from "@/lib/mcp/claude-code-command";
import type { MfaFactors } from "@/lib/recent-identity";

export type ApiTokenRow = {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

export type ApiTokensMfaState = { enrolled: boolean; factors: MfaFactors; freshUntil: number | null };

const initialState: CreateApiTokenState = { ok: null };

const SCOPE_CHOICES = [
  { scope: "budgets:read", label: "Read budgets", endpoint: "GET /api/v1/budgets" },
  { scope: "transactions:read", label: "Read transactions", endpoint: "GET /api/v1/transactions" },
  { scope: "transactions:write", label: "Add expenses and income", endpoint: "POST /api/v1/transactions" },
  { scope: "accounts:read", label: "Read accounts and categories", endpoint: "GET /api/v1/accounts, /categories" },
  { scope: "mcp:read", label: "Let Claude Code read your finances (AI connector)", endpoint: "/api/mcp" },
  { scope: "mcp:write", label: "Let Claude Code read and make changes, one at a time (AI connector)", endpoint: "/api/mcp" },
] as const;

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function fmtExpiry(iso: string | null): string {
  if (!iso) return "never expires";
  const at = new Date(iso);
  return at.getTime() <= Date.now() ? `expired ${fmtDate(iso)}` : `expires ${fmtDate(iso)}`;
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={secondaryBtnClass}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard blocked — user can still select the text manually */
        }
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** How to add a token given the AI connector to Claude Code, with the token already in it. */
function ClaudeCodeCommand({ url, token, enabled }: { url: string; token: string; enabled: boolean }) {
  const command = claudeCodeCommand(url, token);
  return (
    <div className="space-y-2">
      <p className="text-sm text-emerald-100">To use it in Claude Code, run:</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-lg border border-emerald-500/30 bg-slate-950/70 px-3 py-2 font-mono text-xs text-emerald-100">
          {command}
        </code>
        <CopyButton value={command} />
      </div>
      {enabled ? null : (
        <p className="text-sm text-amber-200">
          AI apps are turned off on this server, so the token won’t work until a server admin turns them on under Server
          admin → Integrations.
        </p>
      )}
    </div>
  );
}

export function ApiTokensPanel({ tokens, mfa }: { tokens: ApiTokenRow[]; mfa: ApiTokensMfaState }) {
  const [state, formAction, pending] = useActionState(createApiTokenAction, initialState);
  const stepUp = useStepUp(mfa.freshUntil, mfa.factors);
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [verifying, startVerify] = useTransition();

  // A token is a standing credential for an external app: confirm with a passkey first,
  // then hand the same form data to the action (which enforces the same rule server-side).
  const submitWithStepUp = (form: HTMLFormElement) => {
    const formData = new FormData(form);
    setStepUpError(null);
    startVerify(async () => {
      const outcome = await stepUp.ensureFresh();
      if (!outcome.ok) {
        if (!outcome.cancelled) setStepUpError(outcome.error);
        return;
      }
      formAction(formData);
      form.reset();
    });
  };
  const needsPasskey = !mfa.enrolled;
  const mfaError = stepUpError ?? (state.ok === false && state.code ? state.error : null);

  return (
    <section aria-labelledby="api-tokens-heading" className="space-y-6">
      <header className="space-y-2">
        <h3 id="api-tokens-heading" className="text-base font-semibold text-slate-100 lg:text-lg">API tokens</h3>
        <p className="max-w-prose text-sm leading-relaxed text-slate-400">
          Connect external apps, like your Life Dashboard or a phone shortcut, to your data over the API. Each token
          can do only what you tick below, is shown once, and can be revoked anytime. Send it as{" "}
          <code className="rounded bg-slate-800 px-1 py-0.5 text-xs">Authorization: Bearer …</code>.
        </p>
      </header>

      {state.ok === true ? (
        <div className="space-y-3 rounded-2xl border border-emerald-500/40 bg-emerald-950/40 p-3.5">
          <p className="text-sm font-medium text-emerald-200">
            Token “{state.name}” created — copy it now. For your security it won’t be shown again.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg border border-emerald-500/30 bg-slate-950/70 px-3 py-2 font-mono text-xs text-emerald-100">
              {state.token}
            </code>
            <CopyButton value={state.token} />
          </div>
          {state.mcp ? <ClaudeCodeCommand url={state.mcp.url} token={state.token} enabled={state.mcp.enabled} /> : null}
        </div>
      ) : null}

      {needsPasskey ? (
        <div className="rounded-2xl border border-amber-800/80 bg-amber-950/40 p-4 text-sm text-amber-100">
          Creating a token requires a passkey or an authenticator app.{" "}
          <Link href="/settings/security" className="font-medium underline underline-offset-4">
            Add one in Security
          </Link>{" "}
          first.
        </div>
      ) : null}

      {mfaError ? (
        <div role="alert" className="rounded-2xl border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-100">
          {mfaError}
        </div>
      ) : state.ok === false ? (
        <div className="rounded-2xl border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-100">
          {state.error}
        </div>
      ) : null}

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submitWithStepUp(e.currentTarget);
        }}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex-1 space-y-1.5">
            <span className="text-sm font-medium text-slate-300">Token name</span>
            <input
              name="name"
              className={inputClass}
              placeholder="e.g. Life Dashboard"
              maxLength={60}
              required
              autoComplete="off"
            />
          </label>
          <label className="space-y-1.5">
            <span className="text-sm font-medium text-slate-300">Expires</span>
            <select name="expiresInDays" className={inputClass} defaultValue="90">
              <option value="30">In 30 days</option>
              <option value="90">In 90 days</option>
              <option value="365">In 1 year</option>
              <option value="never">Never</option>
            </select>
          </label>
          <button type="submit" className={primaryBtnClass} disabled={pending || verifying || needsPasskey}>
            {verifying ? "Confirming…" : pending ? "Creating…" : "Create token"}
          </button>
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium text-slate-300">What it may do</legend>
          {SCOPE_CHOICES.map((choice) => (
            <label key={choice.scope} className="flex items-start gap-2 text-sm text-slate-300">
              <input type="checkbox" name="scopes" value={choice.scope} defaultChecked={choice.scope === "budgets:read"} className="mt-1" />
              <span>
                {choice.label}{" "}
                <code className="rounded bg-slate-800 px-1 py-0.5 text-xs text-slate-400">{choice.endpoint}</code>
              </span>
            </label>
          ))}
        </fieldset>
      </form>

      <div className="space-y-2">
        <h3 className="text-sm font-medium text-slate-300">Your tokens</h3>
        {tokens.length === 0 ? (
          <p className="text-sm text-slate-500">No tokens yet.</p>
        ) : (
          <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-2xl border border-slate-800/80">
            {tokens.map((token) => (
              <li key={token.id} className="flex flex-wrap items-center justify-between gap-3 bg-slate-950/40 p-4">
                <div className="min-w-0 space-y-1">
                  <p className="truncate text-sm font-medium text-slate-100">{token.name}</p>
                  <p className="font-mono text-xs text-slate-400">{token.tokenPrefix}…</p>
                  <p className="text-xs text-slate-500">
                    {token.scopes} · created {fmtDate(token.createdAt)} ·{" "}
                    {token.lastUsedAt ? `last used ${fmtDate(token.lastUsedAt)}` : "never used"} ·{" "}
                    {fmtExpiry(token.expiresAt)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {/\bmcp:(read|write)\b/.test(token.scopes) ? (
                    <Link
                      href={`/settings/security/ai-activity?app=${encodeURIComponent(token.id)}`}
                      className={secondaryBtnClass}
                      aria-label={`What ${token.name} did`}
                    >
                      Activity
                    </Link>
                  ) : null}
                  <ServerActionForm action={revokeApiTokenAction}>
                    <input type="hidden" name="tokenId" value={token.id} />
                    <button type="submit" className={secondaryBtnClass}>
                      Revoke
                    </button>
                  </ServerActionForm>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
