import type { PrismaClient } from "@prisma/client";
import { API_SCOPES, parseScopes } from "@/lib/api-token";
import { MCP_ACTIVITY_RETENTION_DAYS, type ActivityChange, type ActivityTarget } from "@/lib/mcp/activity";
import { SHOW_CHART_TOOL } from "@/lib/mcp/charts";
import { READ_TOOLS } from "@/lib/mcp/read-tools";
import { WRITE_TOOLS } from "@/lib/mcp/write-tools";

/**
 * Reading the AI activity log back for the person it belongs to: the website's AI activity page
 * and the phone's `GET /api/v1/app/ai/activity` show the same entries. Newest first, a page at a
 * time, for one app or all of them, and changes only when asked.
 */

export const MCP_ACTIVITY_PAGE_SIZE = 50;

const TOOL_TITLES = new Map([...READ_TOOLS, SHOW_CHART_TOOL, ...WRITE_TOOLS].map((tool) => [tool.name, tool.title]));

/** An app that has called tools (or could), for the app filter. `connected` is false once it is gone. */
export type ActivityApp = { id: string; label: string; kind: "connection" | "token"; connected: boolean };

/** A record a change touched, named as it is now; `label` is null once it no longer exists. */
export type ActivityTargetView = ActivityTarget & { label: string | null };

export type ActivityEntry = {
  id: string;
  at: string;
  appId: string;
  app: string;
  tool: string;
  /** The tool's title, as Claude shows it ("Change an entry"). */
  title: string;
  writes: boolean;
  ok: boolean;
  error: string | null;
  /** The inputs, trimmed when they were kept. */
  args: Record<string, unknown> | null;
  /** A read's row counts. */
  counts: Record<string, number> | null;
  /** What the change's audit row said (which fields, which action). */
  details: Record<string, unknown>[];
  /** Each field the change moved on the record, old and new; with `removed`, what the record was. */
  changes: ActivityChange[];
  removed: boolean;
  targets: ActivityTargetView[];
  durationMs: number;
};

export type ActivityPage = {
  entries: ActivityEntry[];
  /** Pass back as `before` for the next, older page; null on the last one. */
  nextCursor: string | null;
  apps: ActivityApp[];
  retentionDays: number;
};

export type ActivityQuery = { appId?: string | null; changesOnly?: boolean; before?: string | null; limit?: number };

function parse<T>(json: string | null, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

/** The apps to filter by: what is connected now, and anything that left rows behind. */
async function activityApps(db: PrismaClient, userId: string): Promise<ActivityApp[]> {
  const [connections, tokens, logged] = await Promise.all([
    db.mcpConnection.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, select: { id: true, clientName: true, clientHost: true } }),
    db.personalAccessToken.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, tokenPrefix: true, scopes: true },
    }),
    db.mcpToolCall.groupBy({ by: ["connectionId", "appLabel", "callerKind"], where: { userId }, _max: { createdAt: true } }),
  ]);
  const apps = new Map<string, ActivityApp>();
  for (const c of connections) {
    apps.set(c.id, { id: c.id, label: c.clientName ? `${c.clientName} (${c.clientHost})` : c.clientHost, kind: "connection", connected: true });
  }
  for (const t of tokens) {
    const scopes = parseScopes(t.scopes);
    if (!scopes.includes(API_SCOPES.mcpRead) && !scopes.includes(API_SCOPES.mcpWrite)) continue;
    apps.set(t.id, { id: t.id, label: `Token "${t.name}" (${t.tokenPrefix}…)`, kind: "token", connected: true });
  }
  const gone = logged
    .filter((row) => !apps.has(row.connectionId))
    .sort((a, b) => (b._max.createdAt?.getTime() ?? 0) - (a._max.createdAt?.getTime() ?? 0));
  for (const row of gone) {
    if (apps.has(row.connectionId)) continue;
    apps.set(row.connectionId, { id: row.connectionId, label: row.appLabel, kind: row.callerKind === "token" ? "token" : "connection", connected: false });
  }
  return [...apps.values()];
}

/** Types whose records are read for their current name; a missing one no longer exists. */
const LOOKED_UP = new Set([
  "transaction",
  "account",
  "category",
  "savings_goal",
  "transaction_rule",
  "recurring_transaction",
  "tag",
  "planned_transaction",
  "owed_share",
]);

const OTHER_NAMES: Record<string, string> = {
  user: "Safe to spend",
  plaid_staged_transaction: "A change from the bank",
  investment: "Investment",
  contribution_room: "Contribution room",
};

/** What each touched record is called now, by type and id. Missing from the map once it is gone. */
async function targetLabels(db: PrismaClient, userId: string, targets: ActivityTarget[]): Promise<Map<string, string>> {
  const idsOf = (type: string) => [...new Set(targets.filter((t) => t.type === type).map((t) => t.id))];
  const where = (type: string) => ({ userId, id: { in: idsOf(type) } });
  const none = Promise.resolve([] as { id: string; label: string }[]);
  const [transactions, accounts, categories, goals, rules, recurring, tags, plans, shares] = await Promise.all([
    idsOf("transaction").length
      ? db.transaction.findMany({ where: where("transaction"), select: { id: true, title: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.title || "Untitled entry" })))
      : none,
    idsOf("account").length ? db.account.findMany({ where: where("account"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name }))) : none,
    idsOf("category").length ? db.category.findMany({ where: where("category"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name }))) : none,
    idsOf("savings_goal").length
      ? db.savingsGoal.findMany({ where: where("savings_goal"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name })))
      : none,
    idsOf("transaction_rule").length
      ? db.transactionRule.findMany({ where: where("transaction_rule"), select: { id: true, titlePattern: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.titlePattern })))
      : none,
    idsOf("recurring_transaction").length
      ? db.recurringTransaction.findMany({ where: where("recurring_transaction"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name })))
      : none,
    idsOf("tag").length ? db.tag.findMany({ where: where("tag"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name }))) : none,
    idsOf("planned_transaction").length
      ? db.plannedTransaction.findMany({ where: where("planned_transaction"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name })))
      : none,
    idsOf("owed_share").length ? db.owedShare.findMany({ where: where("owed_share"), select: { id: true, name: true } }).then((rows) => rows.map((r) => ({ id: r.id, label: r.name }))) : none,
  ]);
  const labels = new Map<string, string>();
  const put = (type: string, rows: { id: string; label: string }[]) => rows.forEach((r) => labels.set(`${type}:${r.id}`, r.label));
  put("transaction", transactions);
  put("account", accounts);
  put("category", categories);
  put("savings_goal", goals);
  put("transaction_rule", rules);
  put("recurring_transaction", recurring);
  put("tag", tags);
  put("planned_transaction", plans);
  put("owed_share", shares);
  for (const t of targets) {
    if (LOOKED_UP.has(t.type)) continue;
    // Not looked up: a month and an insight are named by their id already; the rest by what they are.
    labels.set(`${t.type}:${t.id}`, OTHER_NAMES[t.type] ?? (t.type === "month" || t.type === "insight" ? t.id : t.type.replace(/_/g, " ")));
  }
  return labels;
}

/** One page of the person's AI activity, newest first. */
export async function loadMcpActivity(db: PrismaClient, userId: string, query: ActivityQuery = {}): Promise<ActivityPage> {
  const limit = Math.min(Math.max(query.limit ?? MCP_ACTIVITY_PAGE_SIZE, 1), 100);
  const where = {
    userId,
    ...(query.appId ? { connectionId: query.appId } : {}),
    ...(query.changesOnly ? { writes: true } : {}),
  };
  const cursorRow = query.before ? await db.mcpToolCall.findFirst({ where: { id: query.before, userId }, select: { id: true } }) : null;
  const [rows, apps] = await Promise.all([
    db.mcpToolCall.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursorRow ? { cursor: { id: cursorRow.id }, skip: 1 } : {}),
    }),
    activityApps(db, userId),
  ]);
  const page = rows.slice(0, limit);
  const targetsByRow = page.map((row) => parse<ActivityTarget[]>(row.targetsJson, []));
  const labels = await targetLabels(db, userId, targetsByRow.flat());
  const entries = page.map((row, i): ActivityEntry => {
    const summary = parse<{ counts?: Record<string, number>; details?: Record<string, unknown>[]; changes?: ActivityChange[]; removed?: boolean } | null>(row.summaryJson, null);
    return {
      id: row.id,
      at: row.createdAt.toISOString(),
      appId: row.connectionId,
      app: row.appLabel,
      tool: row.tool,
      title: TOOL_TITLES.get(row.tool) ?? row.tool,
      writes: row.writes,
      ok: row.ok,
      error: row.error,
      args: parse<Record<string, unknown> | null>(row.argsJson, null),
      counts: summary?.counts ?? null,
      details: summary?.details ?? [],
      changes: summary?.changes ?? [],
      removed: summary?.removed === true,
      targets: targetsByRow[i].map((t) => ({ ...t, label: labels.get(`${t.type}:${t.id}`) ?? null })),
      durationMs: row.durationMs,
    };
  });
  return {
    entries,
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    apps,
    retentionDays: MCP_ACTIVITY_RETENTION_DAYS,
  };
}
