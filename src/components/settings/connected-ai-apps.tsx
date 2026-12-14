"use client";

import Link from "next/link";
import { disconnectMcpConnectionAction, setMcpConnectionChangesAction } from "@/app/actions/mcp-connections";
import { secondaryBtnClass } from "@/components/forms/shared";
import { useConfirmIdentity } from "@/components/mfa/confirm-identity";
import { ServerActionForm } from "@/components/server-action-form";

export type ConnectedAiAppRow = {
  id: string;
  host: string;
  name: string | null;
  /** "Read only", or "Read and change" when the person also allowed the write tools. */
  access: string;
  canChange: boolean;
  returnsTo: string;
  createdAt: string;
  lastUsedAt: string | null;
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Settings → Security: the AI apps (Claude) connected to this account, each with Activity (what
 * it did), Stop changes or Allow changes (which asks "Confirm it's you" first) and Disconnect.
 */
export function ConnectedAiApps({
  connections,
  idleDays,
  enabled,
  hasActivity = false,
}: {
  connections: ConnectedAiAppRow[];
  idleDays: number;
  enabled: boolean;
  /** Whether the AI activity log has anything to show, for its link. */
  hasActivity?: boolean;
}) {
  const confirmIdentity = useConfirmIdentity();
  return (
    <div className="space-y-3">
      {connections.length === 0 ? (
        <p className="text-sm text-slate-500">
          {enabled
            ? "No AI apps are connected. To connect Claude, add this server's connector address in Claude's connector settings."
            : "No AI apps are connected, and a server admin has not turned AI apps on for this server."}
        </p>
      ) : (
        <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-2xl border border-slate-800/80">
          {connections.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 bg-slate-950/40 p-4">
              <div className="min-w-0 space-y-1">
                <p className="truncate text-sm font-medium text-slate-100">
                  {c.name ?? c.host} <span className="font-normal text-slate-400">· {c.host}</span>
                </p>
                <p className="text-xs text-slate-500">
                  {c.access} · returns to {c.returnsTo} · connected {fmtDate(c.createdAt)} ·{" "}
                  {c.lastUsedAt ? `last used ${fmtDate(c.lastUsedAt)}` : "not used yet"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/settings/security/ai-activity?app=${encodeURIComponent(c.id)}`}
                  className={secondaryBtnClass}
                  aria-label={`What ${c.name ?? c.host} did`}
                >
                  Activity
                </Link>
                <ServerActionForm
                  action={setMcpConnectionChangesAction}
                  beforeSubmit={c.canChange ? undefined : confirmIdentity}
                >
                  <input type="hidden" name="connectionId" value={c.id} />
                  <input type="hidden" name="allowChanges" value={c.canChange ? "0" : "1"} />
                  <button
                    type="submit"
                    className={secondaryBtnClass}
                    aria-label={`${c.canChange ? "Stop changes from" : "Allow changes from"} ${c.name ?? c.host}`}
                  >
                    {c.canChange ? "Stop changes" : "Allow changes"}
                  </button>
                </ServerActionForm>
                <ServerActionForm action={disconnectMcpConnectionAction}>
                  <input type="hidden" name="connectionId" value={c.id} />
                  <button type="submit" className={secondaryBtnClass} aria-label={`Disconnect ${c.name ?? c.host}`}>
                    Disconnect
                  </button>
                </ServerActionForm>
              </div>
            </li>
          ))}
        </ul>
      )}
      {hasActivity ? (
        <p className="text-sm">
          <Link href="/settings/security/ai-activity" className="text-blue-300 hover:text-blue-200">
            See what AI apps did
          </Link>
          <span className="text-slate-500"> · every tool they called, what they changed and what they were refused</span>
        </p>
      ) : null}
      <p className="text-xs text-slate-500">
        Stop changes leaves an app able only to read, from its next request. A connection not used for {idleDays} days
        ends on its own. Changing your password or signing out everywhere ends every connection too.
      </p>
    </div>
  );
}
