import Link from "next/link";
import { AiActivityList } from "@/components/settings/ai-activity-list";
import { SettingsCard, SettingsPage } from "@/components/settings/ui";
import { parseActivityQuery } from "@/lib/api-v1/ai-connections";
import { homeCurrencyOf } from "@/lib/home-currency";
import { loadMcpActivity } from "@/lib/mcp/activity-data";
import { prisma } from "@/lib/prisma";
import { requireLoadedUser } from "@/lib/session";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PATH = "/settings/security/ai-activity";

function chipClass(active: boolean): string {
  return `rounded-full border px-3 py-1 text-xs ${
    active ? "border-blue-400/70 bg-blue-500/15 text-blue-100" : "border-slate-700 text-slate-300 hover:border-slate-500 hover:text-slate-100"
  }`;
}

/**
 * Settings → Security → AI activity: every tool an AI app (Claude, or Claude Code with a token)
 * called through the connector, newest first, for checking what it read and changed.
 */
export default async function AiActivityPage({ searchParams }: { searchParams: SearchParams }) {
  const { user } = await requireLoadedUser();
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const key of ["app", "changes", "before"]) {
    const value = Array.isArray(sp[key]) ? sp[key][0] : sp[key];
    if (value) params.set(key, value);
  }
  const query = parseActivityQuery(params);
  const page = await loadMcpActivity(prisma, user.id, query);
  const app = page.apps.find((a) => a.id === query.appId) ?? null;

  const href = (changes: { app?: string | null; changesOnly?: boolean; before?: string | null }) => {
    const next = new URLSearchParams();
    const appId = changes.app === undefined ? query.appId : changes.app;
    const changesOnly = changes.changesOnly ?? query.changesOnly;
    if (appId) next.set("app", appId);
    if (changesOnly) next.set("changes", "1");
    if (changes.before) next.set("before", changes.before);
    const s = next.toString();
    return s ? `${PATH}?${s}` : PATH;
  };

  return (
    <SettingsPage
      section="security"
      actions={
        <Link href="/settings/security#connected-ai-apps" className="text-sm text-blue-300 hover:text-blue-200">
          Back to Connected AI apps
        </Link>
      }
    >
      <SettingsCard
        id="ai-activity"
        title="AI activity"
        description={`Every tool an AI app called on your finances: what it read, what it changed and what it was refused. Open a line to see what it sent. Kept ${page.retentionDays} days, also after you disconnect the app.`}
      >
        <div className="space-y-3">
          <nav aria-label="Which app" className="flex flex-wrap gap-2">
            <Link href={href({ app: null, before: null })} className={chipClass(!query.appId)} aria-current={!query.appId ? "true" : undefined}>
              All apps
            </Link>
            {page.apps.map((a) => (
              <Link
                key={a.id}
                href={href({ app: a.id, before: null })}
                className={chipClass(query.appId === a.id)}
                aria-current={query.appId === a.id ? "true" : undefined}
              >
                {a.label}
                {a.connected ? "" : " · disconnected"}
              </Link>
            ))}
          </nav>
          <nav aria-label="What to show" className="flex flex-wrap gap-2">
            <Link href={href({ changesOnly: false, before: null })} className={chipClass(!query.changesOnly)} aria-current={!query.changesOnly ? "true" : undefined}>
              Everything
            </Link>
            <Link href={href({ changesOnly: true, before: null })} className={chipClass(query.changesOnly)} aria-current={query.changesOnly ? "true" : undefined}>
              Changes only
            </Link>
          </nav>
        </div>
        {page.entries.length === 0 ? (
          <p className="text-sm text-slate-500">
            {query.before
              ? "Nothing older."
              : `${app ? `${app.label} has` : "No AI app has"} ${query.changesOnly ? "changed nothing" : "called no tools"} in the last ${page.retentionDays} days.`}
          </p>
        ) : (
          <AiActivityList entries={page.entries} timezone={user.timezone} currency={homeCurrencyOf(user.countryCode)} />
        )}
        <div className="flex flex-wrap gap-4 text-sm">
          {query.before ? (
            <Link href={href({ before: null })} className="text-blue-300 hover:text-blue-200">
              Newest
            </Link>
          ) : null}
          {page.nextCursor ? (
            <Link href={href({ before: page.nextCursor })} className="text-blue-300 hover:text-blue-200">
              Older
            </Link>
          ) : null}
        </div>
      </SettingsCard>
    </SettingsPage>
  );
}
