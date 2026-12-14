import type { PrismaClient } from "@prisma/client";

/**
 * The AI activity log: one `McpToolCall` row for every tool an AI app calls on `/api/mcp`, so the
 * person can see what it read and changed (Settings → Security → AI activity, and the phone's AI
 * Apps screen). The `mcp_change` audit row each change leaves is the security record and stays as
 * it is; this log is the person's own view, and keeps as little of their data as does the job:
 * - the inputs, trimmed (short strings, a few list items, never anything named like a secret);
 * - for a read, only how many rows came back, never the answer;
 * - for a change, the records it touched, the audit row's details, and the old and new values of
 *   what changed on the record (`activity-snapshots.ts`).
 * Rows outlive the connection or token that made them, so an app cut off for doing something
 * wrong can still be checked, and are pruned after `MCP_ACTIVITY_RETENTION_DAYS`.
 */

export const MCP_ACTIVITY_RETENTION_DAYS = 90;

/** A record a change touched, as the `mcp_change` audit row names it. */
export type ActivityTarget = { type: string; id: string };

/** What a write tool's audit rows add to its call's log row, filled in as the tool runs. */
export type ActivityTrail = { targets: ActivityTarget[]; details: Record<string, unknown>[] };

export function newActivityTrail(): ActivityTrail {
  return { targets: [], details: [] };
}

/** One field a change moved: what it was and what it became. `after` is null once removed. */
export type ActivityChange = { field: string; before: unknown; after: unknown };

const SECRET_KEY = /password|secret|token|authorization|cookie/i;
const MAX_STRING = 200;
const MAX_ITEMS = 20;
const MAX_DEPTH = 4;
/** The most JSON one column keeps; past it, strings are cut harder, then only the keys are kept. */
export const MAX_LOGGED_JSON = 2_000;

function trim(value: unknown, depth: number, maxString: number): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.length > maxString ? `${value.slice(0, maxString)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return "…";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((item) => trim(item, depth + 1, maxString));
    return value.length > MAX_ITEMS ? [...items, `… ${value.length - MAX_ITEMS} more`] : items;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key) || child === undefined) continue;
      out[key] = trim(child, depth + 1, maxString);
    }
    return out;
  }
  return String(value);
}

/**
 * `value` as JSON small enough to keep: trimmed as above, then with strings cut to 40 characters,
 * then only its keys. Null for nothing worth keeping.
 */
export function compactJson(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0) return null;
  for (const maxString of [MAX_STRING, 40]) {
    const json = JSON.stringify(trim(value, 0, maxString));
    if (json.length <= MAX_LOGGED_JSON) return json;
  }
  const keys = typeof value === "object" && !Array.isArray(value) ? Object.keys(value as object).slice(0, 30) : [];
  return JSON.stringify({ _trimmed: true, keys });
}

/**
 * What a read handed back, without handing it back: how many rows each top-level list had
 * (`{ transactions: 12 }`), or `{ rows: n }` for a bare list. Null when the answer had no lists.
 */
export function readCounts(data: unknown): Record<string, number> | null {
  if (Array.isArray(data)) return { rows: data.length };
  if (!data || typeof data !== "object") return null;
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (Array.isArray(value)) counts[key] = value.length;
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

/**
 * The fields that differ between a record before and after a change. A record that is gone
 * afterwards lists every field it had, each with `after: null`; one that did not exist before
 * lists nothing (the inputs already say what was added).
 */
export function diffSnapshots(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): ActivityChange[] {
  if (!before) return [];
  if (!after) return Object.entries(before).map(([field, value]) => ({ field, before: value, after: null }));
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: ActivityChange[] = [];
  for (const field of fields) {
    const was = before[field] ?? null;
    const now = after[field] ?? null;
    if (JSON.stringify(was) !== JSON.stringify(now)) changes.push({ field, before: was, after: now });
  }
  return changes;
}

export type RecordMcpToolCallInput = {
  userId: string;
  connectionId: string;
  callerKind: "connection" | "token";
  appLabel: string;
  tool: string;
  writes: boolean;
  args: unknown;
  ok: boolean;
  error?: string | null;
  /** A read's answer, counted here and not kept. */
  data?: unknown;
  trail?: ActivityTrail;
  changes?: ActivityChange[];
  /** The record is gone after the change (taken back), so `changes` is what it was. */
  removed?: boolean;
  durationMs: number;
};

/** Prune expired rows roughly once in this many calls. */
const RETENTION_SWEEP_ODDS = 100;

async function maybePrune(db: PrismaClient, random: () => number) {
  if (Math.floor(random() * RETENTION_SWEEP_ODDS) !== 0) return;
  const cutoff = new Date(Date.now() - MCP_ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await db.mcpToolCall.deleteMany({ where: { createdAt: { lt: cutoff } } });
}

/** What goes in `summaryJson`: a read's counts, or a change's details and what moved. */
export function summaryFor(input: Pick<RecordMcpToolCallInput, "writes" | "ok" | "data" | "trail" | "changes" | "removed">): unknown {
  if (!input.ok) return null;
  if (!input.writes) {
    const counts = readCounts(input.data);
    return counts ? { counts } : null;
  }
  const summary: Record<string, unknown> = {};
  if (input.trail && input.trail.details.length > 0) summary.details = input.trail.details;
  if (input.changes && input.changes.length > 0) summary.changes = input.changes;
  if (input.removed) summary.removed = true;
  return Object.keys(summary).length > 0 ? summary : null;
}

/**
 * Keeps one tool call. Never throws: a log that failed to write must not fail the call it was
 * logging (the audit row a change leaves is written either way).
 */
export async function recordMcpToolCall(db: PrismaClient, input: RecordMcpToolCallInput, random = Math.random): Promise<void> {
  try {
    const targets = input.trail?.targets ?? [];
    await db.mcpToolCall.create({
      data: {
        userId: input.userId,
        connectionId: input.connectionId,
        callerKind: input.callerKind,
        appLabel: input.appLabel.slice(0, 120),
        tool: input.tool,
        writes: input.writes,
        argsJson: compactJson(input.args),
        ok: input.ok,
        error: input.error ? input.error.slice(0, 500) : null,
        summaryJson: compactJson(summaryFor(input)),
        targetsJson: targets.length > 0 ? JSON.stringify(targets.slice(0, 10)) : null,
        durationMs: Math.max(0, Math.round(input.durationMs)),
      },
    });
    await maybePrune(db, random);
  } catch (err) {
    if (process.env.NODE_ENV !== "production") console.warn("[mcp-activity] failed to keep a tool call", err);
  }
}
