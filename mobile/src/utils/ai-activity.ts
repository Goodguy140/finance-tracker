import type { Href } from 'expo-router';

import type { Me } from '@/api/types';
import { formatCents } from '@/utils/money';

/**
 * The phone side of the AI activity log (`GET /api/v1/app/ai/activity`; the server's
 * `src/lib/mcp/activity-data.ts`): every tool an AI app called on the person's finances, newest
 * first. Changes are shown one by one; each run of reads by the same app folds into one quiet
 * row, as on the website (`src/lib/mcp/activity-view.ts` there). Pure functions only;
 * `src/screens/settings/ai-activity.tsx` draws them.
 */

export const AI_ACTIVITY_PATH = '/api/v1/app/ai/activity';

export type AiActivityChange = { field: string; before: unknown; after: unknown };
export type AiActivityTarget = { type: string; id: string; label: string | null };

export type AiActivityEntry = {
  id: string;
  at: string;
  appId: string;
  app: string;
  tool: string;
  title: string;
  writes: boolean;
  ok: boolean;
  error: string | null;
  args: Record<string, unknown> | null;
  counts: Record<string, number> | null;
  details: Record<string, unknown>[];
  changes: AiActivityChange[];
  removed: boolean;
  targets: AiActivityTarget[];
  durationMs: number;
};

export type AiActivityApp = { id: string; label: string; kind: 'connection' | 'token'; connected: boolean };

/** `GET /api/v1/app/ai/activity`. */
export type AiActivityPage = {
  entries: AiActivityEntry[];
  nextCursor: string | null;
  apps: AiActivityApp[];
  retentionDays: number;
};

/** Whether the server keeps the AI activity log. */
export function canSeeAiActivity(me: Pick<Me, 'features'> | undefined): boolean {
  return me?.features?.includes('ai-activity') ?? false;
}

/** The page of activity to fetch: one app or all, changes only or everything, older than a cursor. */
export function aiActivityPath(input: { appId?: string | null; changesOnly?: boolean; before?: string | null }): string {
  const params = new URLSearchParams();
  if (input.appId) params.set('app', input.appId);
  if (input.changesOnly) params.set('changes', '1');
  if (input.before) params.set('before', input.before);
  const query = params.toString();
  return query ? `${AI_ACTIVITY_PATH}?${query}` : AI_ACTIVITY_PATH;
}

export type AiActivityItem = { kind: 'change'; entry: AiActivityEntry } | { kind: 'reads'; entries: AiActivityEntry[] };

/** Changes stay one per item; reads in a row by the same app fold into one. Order is kept. */
export function groupAiActivity(entries: AiActivityEntry[]): AiActivityItem[] {
  const items: AiActivityItem[] = [];
  for (const entry of entries) {
    const last = items[items.length - 1];
    if (entry.writes) items.push({ kind: 'change', entry });
    else if (last?.kind === 'reads' && last.entries[0].appId === entry.appId) last.entries.push(entry);
    else items.push({ kind: 'reads', entries: [entry] });
  }
  return items;
}

/** The day an entry happened on this phone, `YYYY-MM-DD`, for grouping under day headings. */
export function localDayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Items under a heading per day, newest day first. */
export function aiActivityDays(entries: AiActivityEntry[]): { day: string; items: AiActivityItem[] }[] {
  const days: { day: string; items: AiActivityItem[] }[] = [];
  for (const item of groupAiActivity(entries)) {
    const day = localDayOf(item.kind === 'change' ? item.entry.at : item.entries[0].at);
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}

/** "amountCents" → "Amount", "transferAccount" → "Transfer account". */
export function fieldLabel(field: string): string {
  const words = field
    .replace(/Cents$/, '')
    .replace(/Bps$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A logged value as a person reads it: cents as money, yes/no, "none" for nothing. */
export function formatValue(field: string, value: unknown, currency: string): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number' && /Cents$/.test(field)) return formatCents(value, currency);
  if (typeof value === 'number' && /Bps$/.test(field)) return `${(value / 100).toFixed(2)}%`;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number')) {
    return value.length === 0 ? 'none' : value.join(', ');
  }
  return JSON.stringify(value);
}

const HEADLINE_ARGS = ['title', 'name', 'amountCents', 'monthlyCents', 'date', 'month', 'type', 'decision', 'action'];

/** One line under a change: what moved, what was added, or why it was refused. */
export function changeLine(entry: AiActivityEntry, currency: string): string {
  if (!entry.ok) return entry.error ?? 'Refused.';
  if (entry.removed) return 'Taken back (it can be put back for 15 minutes).';
  if (entry.changes.length > 0) {
    const shown = entry.changes
      .slice(0, 3)
      .map((c) => `${fieldLabel(c.field)}: ${formatValue(c.field, c.before, currency)} → ${formatValue(c.field, c.after, currency)}`);
    return `${shown.join('; ')}${entry.changes.length > 3 ? ` and ${entry.changes.length - 3} more` : ''}`;
  }
  const fields = entry.details.flatMap((d) => (Array.isArray(d.fields) ? d.fields.filter((f): f is string => typeof f === 'string') : []));
  if (fields.length > 0) return `Changed ${fields.map((f) => fieldLabel(f.replace(/^type:/, 'type to ')).toLowerCase()).join(', ')}.`;
  const args = entry.args ?? {};
  const headline = HEADLINE_ARGS.filter((key) => args[key] !== undefined && args[key] !== null).map((key) =>
    key === 'title' || key === 'name' ? String(args[key]) : formatValue(key, args[key], currency),
  );
  return headline.length > 0 ? headline.join(' · ') : 'Done.';
}

/** "6 transactions, 2 accounts", from a read's row counts; null when it had no lists. */
export function countsLine(counts: Record<string, number> | null): string | null {
  if (!counts) return null;
  const parts = Object.entries(counts).map(([key, n]) => `${n} ${fieldLabel(key).toLowerCase()}`);
  return parts.length > 0 ? parts.join(', ') : null;
}

/** "Read 6 times · 2:14 PM to 2:16 PM", for a folded run of reads (newest first). */
export function readsLine(entries: AiActivityEntry[], time: (iso: string) => string): string {
  const count = entries.length === 1 ? 'Read once' : `Read ${entries.length} times`;
  const [from, to] = [time(entries[entries.length - 1].at), time(entries[0].at)];
  const when = from === to ? to : `${from} to ${to}`;
  return `${count} · ${when}`;
}

/** What a touched record is, in words. */
export function targetKind(type: string): string {
  const kinds: Record<string, string> = {
    transaction: 'entry',
    account: 'account',
    category: 'category',
    savings_goal: 'goal',
    transaction_rule: 'rule',
    recurring_transaction: 'recurring rule',
    planned_transaction: 'plan',
    tag: 'tag',
    month: 'month',
    insight: 'insight',
    owed_share: 'money owed',
    plaid_staged_transaction: 'bank change',
    investment: 'investment',
    contribution_room: 'contribution room',
    user: 'setting',
  };
  return kinds[type] ?? type.replace(/_/g, ' ');
}

/** The screen that shows a touched record; null when it is gone or no screen shows it. */
export function targetHref(target: AiActivityTarget): Href | null {
  if (target.label === null && target.type !== 'month' && target.type !== 'insight') return null;
  switch (target.type) {
    case 'transaction':
      return { pathname: '/transactions/[id]', params: { id: target.id } };
    case 'account':
      return { pathname: '/accounts/[id]', params: { id: target.id } };
    case 'category':
      return { pathname: '/category', params: { id: target.id } };
    case 'savings_goal':
      return '/goals';
    case 'transaction_rule':
      return '/settings/rule-list';
    case 'tag':
      return '/settings/tags';
    case 'month':
      return { pathname: '/budgets/review', params: { month: target.id } };
    case 'insight':
      return '/insights';
    case 'recurring_transaction':
      return '/bills';
    case 'planned_transaction':
      return '/upcoming';
    case 'owed_share':
      return '/transactions/owed';
    case 'investment':
    case 'contribution_room':
      return '/investments';
    case 'plaid_staged_transaction':
      return '/review';
    case 'user':
      return '/settings/safe-to-spend';
    default:
      return null;
  }
}
