import type { PrismaClient } from "@prisma/client";
import { getTransactionForApi } from "@/lib/api-v1/transactions";
import { ymdFromDateUtc } from "@/lib/date-only";
import { currentYmdInTimeZone } from "@/lib/period-month";

/**
 * The record a change tool is about to change, read before and again after it runs, so the AI
 * activity log can show what each field was and became (`diffSnapshots` in `activity.ts`). Only
 * the person's own rows are read. Tools that only add something have none: their inputs say
 * what was added. Ids of accounts, categories and tags are shown by name.
 */

type Snapshot = Record<string, unknown>;
type Loader = (db: PrismaClient, user: { id: string; timezone: string }, id: string) => Promise<Snapshot | null>;

/** Bookkeeping columns nobody needs to see change. */
const HIDDEN = new Set([
  "id",
  "userId",
  "createdAt",
  "updatedAt",
  "nameKey",
  "reminderSentForDate",
  "decideRemindedFor",
  "paymentRemindedFor",
  "transactionId",
]);

/** Columns holding an account's, category's or tag's id, and what to call them once named. */
const NAMED: Record<string, { as: string; kind: "account" | "category" | "tag" }> = {
  accountId: { as: "account", kind: "account" },
  transferAccountId: { as: "transferAccount", kind: "account" },
  matchAccountId: { as: "matchAccount", kind: "account" },
  setAccountId: { as: "setAccount", kind: "account" },
  setTransferAccountId: { as: "setTransferAccount", kind: "account" },
  categoryId: { as: "category", kind: "category" },
  setCategoryId: { as: "setCategory", kind: "category" },
  addTagId: { as: "addTag", kind: "tag" },
};

function plain(value: unknown): unknown {
  if (value instanceof Date) {
    return value.getUTCHours() === 0 && value.getUTCMinutes() === 0 && value.getUTCSeconds() === 0
      ? ymdFromDateUtc(value)
      : value.toISOString();
  }
  return value;
}

/** A Prisma row as the log shows it: no bookkeeping, dates as days, ids as names. */
async function shown(db: PrismaClient, userId: string, row: Record<string, unknown> | null): Promise<Snapshot | null> {
  if (!row) return null;
  const out: Snapshot = {};
  const lookups: { key: string; as: string; kind: "account" | "category" | "tag"; id: string }[] = [];
  for (const [key, value] of Object.entries(row)) {
    if (HIDDEN.has(key)) continue;
    const named = NAMED[key];
    if (named) {
      if (typeof value === "string") lookups.push({ key, ...named, id: value });
      else out[named.as] = null;
      continue;
    }
    out[key] = plain(value);
  }
  const ids = (kind: string) => lookups.filter((l) => l.kind === kind).map((l) => l.id);
  const [accounts, categories, tags] = await Promise.all([
    ids("account").length ? db.account.findMany({ where: { userId, id: { in: ids("account") } }, select: { id: true, name: true } }) : [],
    ids("category").length ? db.category.findMany({ where: { userId, id: { in: ids("category") } }, select: { id: true, name: true } }) : [],
    ids("tag").length ? db.tag.findMany({ where: { userId, id: { in: ids("tag") } }, select: { id: true, name: true } }) : [],
  ]);
  const names = new Map([...accounts, ...categories, ...tags].map((r) => [r.id, r.name]));
  for (const lookup of lookups) out[lookup.as] = names.get(lookup.id) ?? lookup.id;
  return out;
}

const entry: Loader = async (db, user, id) => {
  const tx = await getTransactionForApi(db, user.id, id);
  if (!tx) return null;
  return {
    type: tx.type,
    date: tx.date,
    postedDate: tx.postedDate,
    title: tx.title,
    amountCents: tx.amountCents,
    category: tx.categoryName,
    account: tx.accountName,
    transferAccount: tx.transferAccountName,
    paired: tx.transferPeerId !== null,
    note: tx.note,
    tags: tx.tags,
    splits: tx.splits,
    owedShares: tx.owedShares.map((s) => ({ name: s.name, amountCents: s.amountCents, paid: s.paidAt !== null })),
    needsReview: tx.needsReview,
  };
};

const budget: Loader = async (db, user, id) => {
  const category = await db.category.findFirst({ where: { id, userId: user.id }, select: { rolloverSinceMonth: true } });
  if (!category) return null;
  const month = currentYmdInTimeZone(user.timezone).slice(0, 7);
  const [monthly, yearly] = await Promise.all([
    db.budget.findFirst({ where: { userId: user.id, categoryId: id, periodMonth: { lte: month } }, orderBy: { periodMonth: "desc" } }),
    db.yearlyBudget.findFirst({ where: { userId: user.id, categoryId: id, year: { lte: Number(month.slice(0, 4)) } }, orderBy: { year: "desc" } }),
  ]);
  return {
    monthlyCents: monthly?.limitCents ?? null,
    rollover: category.rolloverSinceMonth !== null,
    yearlyCents: yearly?.limitCents ?? null,
  };
};

const row =
  (find: (db: PrismaClient, userId: string, id: string) => Promise<unknown>): Loader =>
  async (db, user, id) =>
    shown(db, user.id, (await find(db, user.id, id)) as Record<string, unknown> | null);

/** Which tools have a record to read, the input naming it, and how to read it. */
const SOURCES: Record<string, { arg: string; load: Loader }> = {
  update_transaction: { arg: "transactionId", load: entry },
  remove_added_entry: { arg: "transactionId", load: entry },
  update_recurring_rule: { arg: "ruleId", load: row((db, userId, id) => db.recurringTransaction.findFirst({ where: { id, userId } })) },
  update_goal: { arg: "goalId", load: row((db, userId, id) => db.savingsGoal.findFirst({ where: { id, userId } })) },
  contribute_to_goal: { arg: "goalId", load: row((db, userId, id) => db.savingsGoal.findFirst({ where: { id, userId } })) },
  update_plan: { arg: "planId", load: row((db, userId, id) => db.plannedTransaction.findFirst({ where: { id, userId } })) },
  update_rule: { arg: "ruleId", load: row((db, userId, id) => db.transactionRule.findFirst({ where: { id, userId } })) },
  update_category: { arg: "categoryId", load: row((db, userId, id) => db.category.findFirst({ where: { id, userId } })) },
  update_tag: { arg: "tagId", load: row((db, userId, id) => db.tag.findFirst({ where: { id, userId } })) },
  update_account: { arg: "accountId", load: row((db, userId, id) => db.account.findFirst({ where: { id, userId } })) },
  mark_owed_paid: { arg: "shareId", load: row((db, userId, id) => db.owedShare.findFirst({ where: { id, userId } })) },
  set_budget: { arg: "categoryId", load: budget },
};

/** Whether `tool` keeps a before-and-after of the record it changes. */
export function hasSnapshot(tool: string): boolean {
  return tool in SOURCES;
}

/**
 * The record `tool` is about to change (or just changed), as the log shows it. Null when the
 * tool has none, the input names nothing, or the record is not the person's. Never throws.
 */
export async function snapshotFor(
  db: PrismaClient,
  tool: string,
  user: { id: string; timezone: string },
  args: unknown,
): Promise<Snapshot | null> {
  const source = SOURCES[tool];
  if (!source || !args || typeof args !== "object") return null;
  const id = (args as Record<string, unknown>)[source.arg];
  if (typeof id !== "string" || id.length === 0) return null;
  try {
    return await source.load(db, user, id);
  } catch {
    return null;
  }
}
