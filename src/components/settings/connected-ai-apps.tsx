"use client";

import { disconnectMcpConnectionAction } from "@/app/actions/mcp-connections";
import { secondaryBtnClass } from "@/components/forms/shared";
import { ServerActionForm } from "@/components/server-action-form";

export type ConnectedAiAppRow = {
  id: string;
  host: string;
  name: string | null;
  /** "Read only", or "Read and change" when the person also allowed the write tools. */
  access: string;
  returnsTo: string;
  createdAt: string;
  lastUsedAt: string | null;
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Settings → Security: the AI apps (Claude) connected to this account, each with Disconnect. */
export function ConnectedAiApps({
  connections,
  idleDays,
  enabled,
}: {
  connections: ConnectedAiAppRow[];
  idleDays: number;
  enabled: boolean;
}) {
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
              <ServerActionForm action={disconnectMcpConnectionAction}>
                <input type="hidden" name="connectionId" value={c.id} />
                <button type="submit" className={secondaryBtnClass} aria-label={`Disconnect ${c.name ?? c.host}`}>
                  Disconnect
                </button>
              </ServerActionForm>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-500">
        A connection not used for {idleDays} days ends on its own. Changing your password or signing out everywhere ends
        every connection too.
      </p>
    </div>
  );
}
