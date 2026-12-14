import Link from "next/link";
import type { ActivityEntry } from "@/lib/mcp/activity-data";
import {
  changeLine,
  countsLine,
  fieldLabel,
  formatValue,
  groupActivity,
  targetKind,
  webHrefFor,
  type ActivityItem,
} from "@/lib/mcp/activity-view";

/**
 * The AI activity log as a list (Settings → Security → AI activity): a day at a time, each change
 * on its own line with what moved and a link to the record, and each run of reads folded into one
 * grey line. Any line opens in place to show the inputs and the result. Plain `<details>`, so it
 * needs no script and no dialog.
 */

type Formatters = { time: Intl.DateTimeFormat; day: Intl.DateTimeFormat; currency: string };

function Inputs({ args, currency }: { args: Record<string, unknown> | null; currency: string }) {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0) return <p className="text-xs text-slate-500">No inputs.</p>;
  return (
    <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="truncate text-slate-500">{fieldLabel(key)}</dt>
          <dd className="break-words text-slate-200">{formatValue(key, value, currency)}</dd>
        </div>
      ))}
    </dl>
  );
}

function EntryDetails({ entry, currency }: { entry: ActivityEntry; currency: string }) {
  return (
    <div className="space-y-3 border-t border-slate-800/80 px-4 py-3">
      <div className="space-y-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">What it sent</p>
        <Inputs args={entry.args} currency={currency} />
      </div>
      {entry.changes.length > 0 ? (
        <div className="space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {entry.removed ? "What it took back" : "What changed"}
          </p>
          <table className="w-full table-fixed text-left text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="w-1/4 pb-1 font-normal">Field</th>
                <th className="pb-1 font-normal">Before</th>
                {entry.removed ? null : <th className="pb-1 font-normal">After</th>}
              </tr>
            </thead>
            <tbody>
              {entry.changes.map((c) => (
                <tr key={c.field} className="align-top">
                  <td className="truncate py-0.5 pr-2 text-slate-400">{fieldLabel(c.field)}</td>
                  <td className="break-words py-0.5 pr-2 text-slate-300">{formatValue(c.field, c.before, currency)}</td>
                  {entry.removed ? null : <td className="break-words py-0.5 text-slate-100">{formatValue(c.field, c.after, currency)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {entry.error ? (
        <p className="text-xs text-red-300">
          <span className="font-semibold">{entry.writes ? "Refused" : "Failed"}:</span> {entry.error}
        </p>
      ) : null}
      {countsLine(entry.counts) ? <p className="text-xs text-slate-400">Answered with {countsLine(entry.counts)}.</p> : null}
      <p className="text-[11px] text-slate-500">
        Tool <code className="text-slate-400">{entry.tool}</code> · {entry.app} · {entry.durationMs} ms
      </p>
    </div>
  );
}

function Targets({ entry }: { entry: ActivityEntry }) {
  if (entry.targets.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      {entry.targets.map((t) => {
        const href = webHrefFor(t);
        const text = `${t.label ?? "No longer exists"} (${targetKind(t.type)})`;
        return href ? (
          <Link key={`${t.type}:${t.id}`} href={href} className="text-blue-300 hover:text-blue-200">
            {text}
          </Link>
        ) : (
          <span key={`${t.type}:${t.id}`} className="text-slate-400">
            {text}
          </span>
        );
      })}
    </span>
  );
}

function ChangeRow({ entry, f }: { entry: ActivityEntry; f: Formatters }) {
  const tone = entry.ok ? "border-l-blue-400/70 bg-slate-950/50" : "border-l-red-400/80 bg-red-950/20";
  return (
    <li data-testid="ai-activity-change">
      <details className={`rounded-xl border border-l-4 border-slate-800/80 ${tone}`}>
        <summary className="cursor-pointer list-none space-y-1 px-4 py-3 [&::-webkit-details-marker]:hidden">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <span className="text-sm font-medium text-slate-100">
              {entry.ok ? null : <span className="mr-2 rounded bg-red-900/60 px-1.5 py-0.5 text-[11px] font-semibold text-red-200">Refused</span>}
              {entry.title}
            </span>
            <span className="text-xs text-slate-500">
              {f.time.format(new Date(entry.at))} · {entry.app}
            </span>
          </span>
          <span className={`block break-words text-sm ${entry.ok ? "text-slate-300" : "text-red-200"}`}>{changeLine(entry, f.currency)}</span>
          <Targets entry={entry} />
        </summary>
        <EntryDetails entry={entry} currency={f.currency} />
      </details>
    </li>
  );
}

function ReadsRow({ entries, f }: { entries: ActivityEntry[]; f: Formatters }) {
  const newest = new Date(entries[0].at);
  const oldest = new Date(entries[entries.length - 1].at);
  const titles = [...new Set(entries.map((e) => e.title))];
  const failed = entries.filter((e) => !e.ok).length;
  const [from, to] = [f.time.format(oldest), f.time.format(newest)];
  const when = from === to ? to : `${from} to ${to}`;
  return (
    <li data-testid="ai-activity-reads">
      <details className="rounded-xl border border-slate-800/50">
        <summary className="cursor-pointer px-4 py-2 text-xs text-slate-500 hover:text-slate-400">
          {entries.length === 1 ? "Read once" : `Read ${entries.length} times`} · {when} · {entries[0].app}
          <span className="block truncate text-slate-600">
            {titles.slice(0, 4).join(", ")}
            {titles.length > 4 ? ` and ${titles.length - 4} more` : ""}
            {failed > 0 ? ` · ${failed} failed` : ""}
          </span>
        </summary>
        <ul className="divide-y divide-slate-800/60 border-t border-slate-800/60">
          {entries.map((entry) => (
            <li key={entry.id}>
              <details>
                <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-3 px-4 py-2 text-xs">
                  <span className={entry.ok ? "text-slate-300" : "text-red-300"}>
                    {entry.title}
                    {countsLine(entry.counts) ? <span className="text-slate-500"> · {countsLine(entry.counts)}</span> : null}
                    {entry.ok ? null : <span> · failed</span>}
                  </span>
                  <span className="text-slate-600">{f.time.format(new Date(entry.at))}</span>
                </summary>
                <EntryDetails entry={entry} currency={f.currency} />
              </details>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function itemDate(item: ActivityItem): string {
  return item.kind === "change" ? item.entry.at : item.entries[0].at;
}

export function AiActivityList({ entries, timezone, currency }: { entries: ActivityEntry[]; timezone: string; currency: string }) {
  const f: Formatters = {
    time: new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hour: "numeric", minute: "2-digit" }),
    day: new Intl.DateTimeFormat("en-CA", { timeZone: timezone, weekday: "long", month: "long", day: "numeric", year: "numeric" }),
    currency,
  };
  const days: { day: string; items: ActivityItem[] }[] = [];
  for (const item of groupActivity(entries)) {
    const day = f.day.format(new Date(itemDate(item)));
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return (
    <div className="space-y-5">
      {days.map(({ day, items }) => (
        <section key={day} aria-label={day} className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">{day}</h4>
          <ul className="space-y-2">
            {items.map((item) =>
              item.kind === "change" ? (
                <ChangeRow key={item.entry.id} entry={item.entry} f={f} />
              ) : (
                <ReadsRow key={item.entries[0].id} entries={item.entries} f={f} />
              ),
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}
