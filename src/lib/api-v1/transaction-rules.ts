import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { homeCurrencyOf } from "@/lib/home-currency";
import { formatCurrency } from "@/lib/money";
import {
  applyTransactionRule,
  createTransactionRule,
  deleteTransactionRule,
  findOwnedRule,
  hideLearnedTitle,
  MAX_TRANSACTION_RULES,
  moveTransactionRule,
  planRuleChanges,
  setTransactionRuleEnabled,
  TransactionRuleError,
  updateTransactionRule,
} from "@/lib/transaction-rule-edits";
import {
  describeRuleActions,
  describeRuleCondition,
  resolveRuleOutcome,
  ruleTitlePatterns,
  visibleLearnedSuggestions,
  type RuleTransactionType,
} from "@/lib/transaction-rules";
import { loadRuleContext, RULE_SPLITS_INCLUDE, toTransactionRuleInput } from "@/lib/transaction-rules-server";
import { learnedTitleSchema, transactionRuleSchema } from "@/lib/validation";

/**
 * "Always file Tim Hortons as Coffee" from the phone: a rule made from an entry or a bank row,
 * saved by Settings → Rules' own `src/lib/transaction-rule-edits.ts`; the person's rules, to
 * change, turn off, reorder or delete; and the learned Title → Category combos no rule covers yet,
 * offered as rules to make.
 */

const OPERATORS = { contains: "CONTAINS", is: "EQUALS", starts_with: "STARTS_WITH" } as const;
const MATCHES = { CONTAINS: "contains", EQUALS: "is", STARTS_WITH: "starts_with" } as const;

/**
 * The account actions, which the AI connector sets (the phone app does not, yet): book matching
 * entries to another account, and book them as a transfer, naming its other account.
 */
const ACCOUNT_ACTIONS = {
  setAccountId: z.string().min(1).nullable().optional(),
  markAsTransfer: z.boolean().optional(),
  /** The transfer's other account; only with `markAsTransfer`. */
  transferAccountId: z.string().min(1).nullable().optional(),
};

/**
 * The website schema's transfer checks, worded for a request: its own messages name the form's
 * boxes. Null when the rule is fine.
 */
function transferRuleRefusal(rule: { markAsTransfer: boolean; setCategoryId?: string; setTransferAccountId?: string; splitLines: number }): ApiRefusal | null {
  const refuse = (error: string): ApiRefusal => ({ ok: false, status: 400, error });
  if (rule.setTransferAccountId && !rule.markAsTransfer) return refuse("'transferAccountId' goes with 'markAsTransfer': true.");
  if (rule.markAsTransfer && rule.setCategoryId) return refuse("A transfer has no category: send 'categoryId': null with 'markAsTransfer': true.");
  if (rule.markAsTransfer && rule.splitLines > 0) return refuse("This rule splits an expense, so it cannot mark a transfer; remove the split on the website first.");
  return null;
}

const ruleSchema = z
  .object({
    /** How the title is matched: contains, is (exactly), or starts with. */
    match: z.enum(["contains", "is", "starts_with"]).default("contains"),
    /** The texts to match; any one matching is enough. */
    texts: z.array(z.string()).min(1, "Enter the text to match."),
    type: z.enum(["expense", "income"]).optional(),
    /** Only entries on this account. */
    accountId: z.string().min(1).nullable().optional(),
    categoryId: z.string().min(1).nullable().optional(),
    rename: z.string().nullable().optional(),
    tag: z.string().nullable().optional(),
    ...ACCOUNT_ACTIONS,
  })
  .strict();

export type ApiRefusal = { ok: false; status: 400 | 404; error: string };

/** A TransactionRuleError as the response it stands for; anything else is a bug and is rethrown. */
export function transactionRuleRefusal(err: unknown): ApiRefusal {
  if (err instanceof TransactionRuleError) return { ok: false, status: err.notFound ? 404 : 400, error: err.message };
  throw err;
}

/** Adds the rule, and says how many past entries it would change if applied. */
export async function createTransactionRuleFromApi(
  db: PrismaClient,
  userId: string,
  body: unknown,
): Promise<{ ok: true; id: string; matches: number } | ApiRefusal> {
  const parsed = ruleSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid rule." };
  const rule = parsed.data;
  const transfer = {
    markAsTransfer: rule.markAsTransfer === true,
    setCategoryId: rule.categoryId ?? undefined,
    setTransferAccountId: rule.transferAccountId ?? undefined,
    splitLines: 0,
  };
  const refusal = transferRuleRefusal(transfer);
  if (refusal) return refusal;
  // The website's own form schema, so the phone's rule meets the same limits.
  const payload = transactionRuleSchema.safeParse({
    titleOperator: OPERATORS[rule.match],
    titlePatterns: rule.texts,
    transactionType: rule.type?.toUpperCase(),
    matchAccountId: rule.accountId ?? undefined,
    setCategoryId: transfer.setCategoryId,
    setTitle: rule.rename?.trim() || undefined,
    setAccountId: rule.setAccountId ?? undefined,
    addTag: rule.tag?.trim() || undefined,
    markAsTransfer: transfer.markAsTransfer || undefined,
    setTransferAccountId: transfer.setTransferAccountId,
    split: [],
  });
  if (!payload.success) return { ok: false, status: 400, error: payload.error.issues[0]?.message ?? "Invalid rule." };
  try {
    const id = await createTransactionRule(db, userId, payload.data);
    const matches = (await planRuleChanges(db, userId, id)).length;
    return { ok: true, id, matches };
  } catch (err) {
    return transactionRuleRefusal(err);
  }
}

type RuleRow = Awaited<ReturnType<typeof findOwnedRule>>;
type RuleUser = { id: string; countryCode: string | null };

/** The names Settings → Rules describes a rule with, the user's own. */
async function ruleLabels(db: PrismaClient, user: RuleUser) {
  const [categories, accounts, tags] = await Promise.all([
    db.category.findMany({ where: { userId: user.id }, select: { id: true, name: true } }),
    db.account.findMany({ where: { userId: user.id }, select: { id: true, name: true } }),
    db.tag.findMany({ where: { userId: user.id }, select: { id: true, name: true } }),
  ]);
  const names = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.id, r.name]));
  const [categoryNames, accountNames, tagNames] = [names(categories), names(accounts), names(tags)];
  const currency = homeCurrencyOf(user.countryCode);
  return {
    category: (id: string) => categoryNames.get(id) ?? "Deleted category",
    account: (id: string) => accountNames.get(id) ?? "Deleted account",
    tag: (id: string) => tagNames.get(id) ?? "Deleted tag",
    amount: (cents: number) => formatCurrency(cents, currency),
    tagName: (id: string) => tagNames.get(id) ?? null,
  };
}

/**
 * Who reads a rule: the phone app, or the AI connector, which also sets the account actions
 * (a new account, marking as a transfer).
 */
export type RuleAudience = "phone" | "connector";

/** What a rule does that only the website's editor sets; a change from the phone or the connector keeps them as they are. */
function websiteOnlySettings(rule: RuleRow, audience: RuleAudience): string[] {
  const phone = audience === "phone";
  return [
    rule.minAmountCents !== null || rule.maxAmountCents !== null ? "an amount range" : null,
    rule.splits.length > 0 ? "a split" : null,
    rule.setAmountCents !== null ? "a new amount" : null,
    phone && rule.setAccountId ? "a new account" : null,
    rule.appendNote ? "a note" : null,
    phone && rule.markAsTransfer ? "marking as a transfer" : null,
  ].filter((part): part is string => part !== null);
}

/** One rule as the phone lists and edits it: Settings → Rules' description, and the fields the phone changes. */
function serializeAppRule(rule: RuleRow, position: number, labels: Awaited<ReturnType<typeof ruleLabels>>, audience: RuleAudience) {
  const input = toTransactionRuleInput(rule);
  return {
    id: rule.id,
    enabled: rule.enabled,
    /** Its place in the order the rules run, from 1. */
    position,
    condition: describeRuleCondition(input, labels),
    actions: describeRuleActions(input, labels),
    match: MATCHES[rule.titleOperator],
    texts: ruleTitlePatterns(rule.titlePattern),
    type: rule.transactionType === "EXPENSE" ? ("expense" as const) : rule.transactionType === "INCOME" ? ("income" as const) : null,
    accountId: rule.matchAccountId,
    categoryId: rule.setCategoryId,
    rename: rule.setTitle,
    tag: rule.addTagId ? labels.tagName(rule.addTagId) : null,
    /** The account it books matching entries to instead of their own. */
    setAccountId: rule.setAccountId,
    /** Books matching entries as transfers between the person's accounts. */
    markAsTransfer: rule.markAsTransfer,
    /** With `markAsTransfer`: the transfer's other account. */
    transferAccountId: rule.setTransferAccountId,
    alsoOnWebsite: websiteOnlySettings(rule, audience),
  };
}

export type AppRule = ReturnType<typeof serializeAppRule>;

function loadRuleRows(db: PrismaClient, userId: string) {
  return db.transactionRule.findMany({
    where: { userId },
    include: RULE_SPLITS_INCLUDE,
    orderBy: [{ priority: "asc" }, { id: "asc" }],
  });
}

/** `GET /api/v1/rules`: every rule in the order they run, as Settings → Rules lists them. */
export async function loadAppRules(db: PrismaClient, user: RuleUser, audience: RuleAudience = "phone") {
  const [rows, labels] = await Promise.all([loadRuleRows(db, user.id), ruleLabels(db, user)]);
  return { max: MAX_TRANSACTION_RULES, rules: rows.map((row, i) => serializeAppRule(row, i + 1, labels, audience)) };
}

/**
 * One rule, out of how many, and with `withMatches` how many past entries applying it would change
 * (Settings → Rules' Apply to past preview). Null when the user has no such rule.
 */
export async function loadAppRule(db: PrismaClient, user: RuleUser, ruleId: string, withMatches: boolean, audience: RuleAudience = "phone") {
  const [rows, labels] = await Promise.all([loadRuleRows(db, user.id), ruleLabels(db, user)]);
  const index = rows.findIndex((row) => row.id === ruleId);
  if (index === -1) return null;
  return {
    rule: serializeAppRule(rows[index], index + 1, labels, audience),
    count: rows.length,
    matches: withMatches ? (await planRuleChanges(db, user.id, ruleId)).length : null,
  };
}

const rulePatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    match: z.enum(["contains", "is", "starts_with"]).optional(),
    texts: z.array(z.string()).min(1, "Enter the text to match.").optional(),
    /** null matches expenses and income alike. */
    type: z.enum(["expense", "income"]).nullable().optional(),
    accountId: z.string().min(1).nullable().optional(),
    categoryId: z.string().min(1).nullable().optional(),
    rename: z.string().nullable().optional(),
    tag: z.string().nullable().optional(),
    ...ACCOUNT_ACTIONS,
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), "Send what to change.");

/**
 * Changes a rule from the phone or the AI connector. Only what the body names changes. The settings
 * neither edits (amounts, a split, a new amount, a note) are carried over, as are the account
 * actions the body does not name (turning off `markAsTransfer` also forgets its other account), and
 * the whole rule is checked again by Settings → Rules' own schema and checks. Says whether anything
 * besides on/off changed.
 */
export async function patchTransactionRuleFromApi(
  db: PrismaClient,
  userId: string,
  ruleId: string,
  body: unknown,
): Promise<{ ok: true; changedRule: boolean } | ApiRefusal> {
  const parsed = rulePatchSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid change." };
  const { enabled, ...edits } = parsed.data;
  const changedRule = Object.values(edits).some((value) => value !== undefined);
  try {
    const rule = await findOwnedRule(db, userId, ruleId);
    if (changedRule) {
      const tagName = rule.addTagId
        ? (await db.tag.findFirst({ where: { id: rule.addTagId, userId }, select: { name: true } }))?.name
        : undefined;
      const keptType = rule.transactionType === "EXPENSE" || rule.transactionType === "INCOME" ? rule.transactionType : undefined;
      const dollars = (cents: number | null) => (cents === null ? undefined : cents / 100);
      const markAsTransfer = edits.markAsTransfer ?? rule.markAsTransfer;
      const transfer = {
        markAsTransfer,
        setCategoryId: edits.categoryId !== undefined ? (edits.categoryId ?? undefined) : (rule.setCategoryId ?? undefined),
        setTransferAccountId:
          edits.transferAccountId !== undefined
            ? (edits.transferAccountId ?? undefined)
            : markAsTransfer
              ? (rule.setTransferAccountId ?? undefined)
              : undefined,
        splitLines: rule.splits.length,
      };
      const refusal = transferRuleRefusal(transfer);
      if (refusal) return refusal;
      const payload = transactionRuleSchema.safeParse({
        titleOperator: edits.match ? OPERATORS[edits.match] : rule.titleOperator,
        titlePatterns: edits.texts ?? ruleTitlePatterns(rule.titlePattern),
        transactionType: edits.type !== undefined ? edits.type?.toUpperCase() : keptType,
        matchAccountId: edits.accountId !== undefined ? (edits.accountId ?? undefined) : (rule.matchAccountId ?? undefined),
        minAmount: dollars(rule.minAmountCents),
        maxAmount: dollars(rule.maxAmountCents),
        setCategoryId: transfer.setCategoryId,
        setTitle: edits.rename !== undefined ? edits.rename?.trim() || undefined : (rule.setTitle ?? undefined),
        setAmount: dollars(rule.setAmountCents),
        setAccountId: edits.setAccountId !== undefined ? (edits.setAccountId ?? undefined) : (rule.setAccountId ?? undefined),
        appendNote: rule.appendNote ?? undefined,
        addTag: edits.tag !== undefined ? edits.tag?.trim() || undefined : tagName,
        markAsTransfer: markAsTransfer || undefined,
        setTransferAccountId: transfer.setTransferAccountId,
        // Stored in hundredths of a percent; the schema takes percent, as typed on the website.
        split: rule.splits.map((line) => ({ categoryId: line.categoryId, basisPoints: line.basisPoints / 100 })),
      });
      if (!payload.success) return { ok: false, status: 400, error: payload.error.issues[0]?.message ?? "Invalid rule." };
      await updateTransactionRule(db, userId, rule.id, payload.data);
    }
    if (enabled !== undefined) await setTransactionRuleEnabled(db, userId, rule.id, enabled);
    return { ok: true, changedRule };
  } catch (err) {
    return transactionRuleRefusal(err);
  }
}

export async function deleteTransactionRuleFromApi(db: PrismaClient, userId: string, ruleId: string): Promise<{ ok: true } | ApiRefusal> {
  try {
    await deleteTransactionRule(db, userId, ruleId);
    return { ok: true };
  } catch (err) {
    return transactionRuleRefusal(err);
  }
}

const moveSchema = z.object({ direction: z.enum(["up", "down"], "'direction' must be up or down.") }).strict();

/** Swaps a rule with the one above or below it, as Settings → Rules' arrows do; says where it is now, from 1. */
export async function moveTransactionRuleFromApi(
  db: PrismaClient,
  userId: string,
  ruleId: string,
  body: unknown,
): Promise<{ ok: true; position: number } | ApiRefusal> {
  const parsed = moveSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid move." };
  try {
    return { ok: true, position: (await moveTransactionRule(db, userId, ruleId, parsed.data.direction)) + 1 };
  } catch (err) {
    return transactionRuleRefusal(err);
  }
}

/** Applies a rule to past entries, as Settings → Rules' Apply does. */
export async function applyTransactionRuleFromApi(
  db: PrismaClient,
  userId: string,
  ruleId: string,
): Promise<{ ok: true; updated: number } | ApiRefusal> {
  try {
    return { ok: true, updated: await applyTransactionRule(db, userId, ruleId) };
  } catch (err) {
    return transactionRuleRefusal(err);
  }
}

/** How many suggestions an answer carries at most, the most recently used titles first. */
export const RULE_SUGGESTION_LIMIT = 60;

/**
 * The learned Title → Category combos (the latest category each expense title was filed under)
 * that are not hidden and that no rule already decides, as rules worth making.
 */
export async function loadRuleSuggestions(db: PrismaClient, userId: string) {
  const [context, categories] = await Promise.all([
    loadRuleContext(userId),
    db.category.findMany({ where: { userId }, select: { id: true, name: true, kind: true } }),
  ]);
  const kinds = new Map(categories.map((c) => [c.id, c.kind as RuleTransactionType]));
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const open = visibleLearnedSuggestions(context.learned, context.hiddenTitleKeys).filter((entry) => {
    if (kinds.get(entry.categoryId) !== "EXPENSE") return false;
    const outcome = resolveRuleOutcome(context.rules, { texts: [entry.title], amountCents: null, accountId: null, type: "EXPENSE" }, kinds);
    return outcome.categoryFrom !== "rule";
  });
  return {
    total: open.length,
    suggestions: open.slice(0, RULE_SUGGESTION_LIMIT).map((entry) => ({
      title: entry.title,
      categoryId: entry.categoryId,
      categoryName: names.get(entry.categoryId) ?? "",
    })),
  };
}

export async function hideRuleSuggestionFromApi(db: PrismaClient, userId: string, body: unknown): Promise<{ ok: true } | ApiRefusal> {
  const parsed = learnedTitleSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Name the title to hide." };
  await hideLearnedTitle(db, userId, parsed.data.title);
  return { ok: true };
}
