import type { ActivityEntry, ActivityTargetView } from "@/lib/mcp/activity-data";
import { formatCurrency } from "@/lib/money";

/**
 * How the website's AI activity page lays the log out: changes one per line, and each run of
 * reads between them folded into one quiet line, so a chat that read twenty things and changed
 * one shows the change first. The phone app keeps its own copy (`mobile/src/utils/ai-activity.ts`).
 */

export type ActivityItem = { kind: "change"; entry: ActivityEntry } | { kind: "reads"; entries: ActivityEntry[] };

/** Changes stay one per item; reads in a row by the same app fold into one. Order is kept. */
export function groupActivity(entries: ActivityEntry[]): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const entry of entries) {
    const last = items[items.length - 1];
    if (entry.writes) items.push({ kind: "change", entry });
    else if (last?.kind === "reads" && last.entries[0].appId === entry.appId) last.entries.push(entry);
    else items.push({ kind: "reads", entries: [entry] });
  }
  return items;
}

/** "amountCents" → "Amount", "transferAccount" → "Transfer account". */
export function fieldLabel(field: string): string {
  const words = field
    .replace(/Cents$/, "")
    .replace(/Bps$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A logged value as a person reads it: cents as money, yes/no, "none" for nothing. */
export function formatValue(field: string, value: unknown, currency: string): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number" && /Cents$/.test(field)) return formatCurrency(value, currency);
  if (typeof value === "number" && /Bps$/.test(field)) return `${(value / 100).toFixed(2)}%`;
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number")) {
    return value.length === 0 ? "none" : value.join(", ");
  }
  return JSON.stringify(value);
}

/** The fields an audit row says changed, by name ("fields": ["amountCents", "title"]). */
function auditedFields(entry: ActivityEntry): string[] {
  return entry.details.flatMap((d) => (Array.isArray(d.fields) ? d.fields.filter((f): f is string => typeof f === "string") : []));
}

/** The inputs most worth a glance on an add: what it was called, how much, when. */
const HEADLINE_ARGS = ["title", "name", "amountCents", "monthlyCents", "date", "month", "type", "decision", "action"];

/** One line under a change: what moved, what was added, or why it was refused. */
export function changeLine(entry: ActivityEntry, currency: string): string {
  if (!entry.ok) return entry.error ?? "Refused.";
  if (entry.removed) return "Taken back (it can be put back for 15 minutes).";
  if (entry.changes.length > 0) {
    const shown = entry.changes
      .slice(0, 3)
      .map((c) => `${fieldLabel(c.field)}: ${formatValue(c.field, c.before, currency)} → ${formatValue(c.field, c.after, currency)}`);
    const more = entry.changes.length > 3 ? ` and ${entry.changes.length - 3} more` : "";
    return `${shown.join("; ")}${more}`;
  }
  const fields = auditedFields(entry);
  if (fields.length > 0) return `Changed ${fields.map((f) => fieldLabel(f.replace(/^type:/, "type to ")).toLowerCase()).join(", ")}.`;
  const args = entry.args ?? {};
  const headline = HEADLINE_ARGS.filter((key) => args[key] !== undefined && args[key] !== null).map((key) =>
    key === "title" || key === "name" ? String(args[key]) : formatValue(key, args[key], currency),
  );
  return headline.length > 0 ? headline.join(" · ") : "Done.";
}

/** "6 transactions, 2 accounts", from a read's row counts; null when it had no lists. */
export function countsLine(counts: Record<string, number> | null): string | null {
  if (!counts) return null;
  const parts = Object.entries(counts).map(([key, n]) => `${n} ${fieldLabel(key).toLowerCase()}`);
  return parts.length > 0 ? parts.join(", ") : null;
}

/** Where on the website a touched record can be seen; null where no page shows it alone. */
export function webHrefFor(target: ActivityTargetView): string | null {
  if (target.label === null && target.type !== "month" && target.type !== "insight") return null;
  switch (target.type) {
    case "transaction":
      return `/search?q=${encodeURIComponent(target.label ?? "")}`;
    case "account":
      return `/accounts/${encodeURIComponent(target.id)}`;
    case "category":
      return `/reports/category?id=${encodeURIComponent(target.id)}`;
    case "savings_goal":
      return "/settings/goals";
    case "transaction_rule":
      return "/settings/rules";
    case "tag":
      return "/settings/tags";
    case "month":
      return `/reports/month?month=${encodeURIComponent(target.id)}`;
    case "insight":
      return "/insights";
    case "recurring_transaction":
    case "planned_transaction":
    case "plaid_staged_transaction":
    case "user":
      return "/";
    default:
      return null;
  }
}

/** What a touched record is, in words, for beside its name. */
export function targetKind(type: string): string {
  const kinds: Record<string, string> = {
    transaction: "entry",
    account: "account",
    category: "category",
    savings_goal: "goal",
    transaction_rule: "rule",
    recurring_transaction: "recurring rule",
    planned_transaction: "plan",
    tag: "tag",
    month: "month",
    insight: "insight",
    owed_share: "money owed",
    plaid_staged_transaction: "bank change",
    investment: "investment",
    contribution_room: "contribution room",
    user: "setting",
  };
  return kinds[type] ?? type.replace(/_/g, " ");
}
