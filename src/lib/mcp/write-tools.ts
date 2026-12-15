import { AccountType } from "@prisma/client";
import { z } from "zod";
import { claimIdempotencyKey, IDEMPOTENCY_KEY_PATTERN, releaseIdempotencyKey } from "@/lib/api-v1/idempotency";
import { createAccountFromApi, patchAccountFromApi } from "@/lib/api-v1/account-edits";
import { parseBalanceBody, recordManualBalance } from "@/lib/api-v1/balances";
import { coverBudgetFromApi, patchBudgetFromApi } from "@/lib/api-v1/budget-edits";
import { createCategoryFromApi, patchCategoryFromApi, patchTagFromApi } from "@/lib/api-v1/category-edits";
import { contributeFromApi, createGoalFromApi, updateGoalFromApi } from "@/lib/api-v1/goals";
import { parseDismissBody } from "@/lib/api-v1/insights";
import { countTransferFromApi, saveInvestmentFlowFromApi, saveInvestmentValueFromApi, setRoomFromApi } from "@/lib/api-v1/investments";
import { parseCloseBody } from "@/lib/api-v1/month-review";
import { createPlanFromApi, updatePlanFromApi } from "@/lib/api-v1/planned";
import { loadAppRecurring } from "@/lib/api-v1/recurring";
import { createRuleFromApi, ruleRefusal, RULE_CADENCES, storedRuleBody, updateRuleFromApi } from "@/lib/api-v1/recurring-rules";
import { parseDecisionBody } from "@/lib/api-v1/review-queue";
import { patchSafeToSpendSettingsFromApi, serializeSafeToSpendSettings } from "@/lib/api-v1/safe-to-spend";
import { createTransactionRuleFromApi, loadAppRule, moveTransactionRuleFromApi, patchTransactionRuleFromApi } from "@/lib/api-v1/transaction-rules";
import {
  createTransactionFromApi,
  deleteTransactionFromApi,
  getTransactionForApi,
  undoDeleteFromApi,
  updateTransactionFromApi,
} from "@/lib/api-v1/transactions";
import { changeTransferFromApi } from "@/lib/api-v1/transfer-marking";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { scheduleBudgetAlertEmails } from "@/lib/budget-alert-dispatch";
import { dateFromYmd, ymdFromDateUtc } from "@/lib/date-only";
import { changeEntryType, EntryTypeError } from "@/lib/entry-type";
import { dismissInsight, restoreInsight } from "@/lib/insights/dismiss";
import { defineTool, type McpToolDefinition, type ToolCaller, type ToolOutcome } from "@/lib/mcp/read-tools";
import { REGISTERED_ACCOUNT_TYPES } from "@/lib/contribution-room";
import { MAX_AMOUNT_CENTS } from "@/lib/money";
import { currentYmdInTimeZone } from "@/lib/period-month";
import { applyStagedRevision, decideStagedRow, dismissStagedRevision, pairStagedTransfers, ReviewDecisionError } from "@/lib/plaid/review-decisions";
import { prisma } from "@/lib/prisma";
import { isOccurrenceRace, postRecurringOccurrence, RecurringOccurrenceError, type PostOutcome } from "@/lib/recurring-post";
import { cancelSubscription, setRecurringRuleEnabled } from "@/lib/recurring-rules";
import { skipRecurringOccurrence } from "@/lib/recurring-skip";
import { closeMonth, reopenMonth, reviewMonth } from "@/lib/reports/month-review-data";
import { MAX_CANCEL_URL_LENGTH } from "@/lib/subscription-cancel";
import { OWED_SHARE_NAME_MAX } from "@/lib/owed-shares";
import { setOwedSharePaid } from "@/lib/owed-to-you";
import { PlanError, recordPlannedTransaction } from "@/lib/planned-transactions-record";
import { TRANSACTION_NOTE_MAX, TRANSACTION_TITLE_MAX } from "@/lib/text-limits";
import { emitTransactionsCreated } from "@/lib/webhooks";

/**
 * The connector's write tools, for a connection the person allowed to make changes
 * (`finance:write`). Each is one small change to one thing, through the same code the phone
 * app's route for it runs, and each leaves an `mcp_change` row in the audit log. None merges, and
 * the one removal is taking back an entry Claude itself added that nobody has reviewed yet
 * (`remove_added_entry`, kept for Undo as the website's delete keeps it). An entry can be changed as the phone changes it (amount, accounts, dates, split lines,
 * money owed back) and counted as an expense, income or transfer. Recurring rules, rules,
 * categories, budgets and accounts can be added and changed as on the phone (never deleted or
 * merged, and a budget never removed); security, sign-in, banks and the server's settings are out
 * of reach. An entry Claude adds, posts, or books or links from the bank's review queue, waits in
 * Needs review, and editing one does not count as a person looking at it.
 */

const ok = (data: unknown): ToolOutcome => ({ ok: true, data });
const refuse = (error: string): ToolOutcome => ({ ok: false, error });

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;
const id = z.string().min(1).max(100);
const realDate = (field: string) =>
  z
    .string()
    .regex(YMD, `${field} must be YYYY-MM-DD`)
    .refine((value) => ymdFromDateUtc(dateFromYmd(value)) === value, `${field} is not a calendar date`);

/**
 * One `mcp_change` row: which tool, from which app and connection, on what. What it names also
 * goes on the call's line in the person's AI activity log.
 */
async function audit(caller: ToolCaller, tool: string, target: { type: string; id: string }, metadata: Record<string, unknown>) {
  caller.trail?.targets.push(target);
  if (Object.keys(metadata).length > 0) caller.trail?.details.push(metadata);
  await recordAuditLog(prisma, {
    userId: caller.user.id,
    action: AUDIT_ACTIONS.mcp_change,
    targetType: target.type,
    targetId: target.id,
    metadata: { via: "mcp", tool, app: caller.app, connectionId: caller.connectionId, ...metadata },
    headers: caller.headers,
  });
}

/** A recurring rule as get_upcoming_bills lists it, after a change. */
async function ruleAsListed(user: Parameters<typeof loadAppRecurring>[0], ruleId: string) {
  const { rules, paused } = await loadAppRecurring(user);
  return [...rules, ...paused].find((rule) => rule.id === ruleId) ?? null;
}

/** The fields of a recurring rule, as the website's Recurring form has them; all optional here. */
const ruleFields = {
  type: z.enum(["expense", "income", "transfer"]).describe("expense is a bill, income is pay."),
  accountId: id.describe("The account it books to; for a transfer, the account the money leaves."),
  categoryId: id.nullable().describe("A bill's or pay's category, of the same kind. Not used for a transfer."),
  transferAccountId: id.nullable().describe("A transfer's other account: where the money goes."),
  name: z.string().trim().min(2).max(80),
  amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).describe("Integer cents, always positive: 1250 is 12.50."),
  cadence: z.enum(RULE_CADENCES).describe("semi_monthly is twice a month on firstDay and secondDay; biennial is every two years."),
  nextExpectedDate: realDate("nextExpectedDate").describe(
    "YYYY-MM-DD, the next date it is due. A weekly or longer rule repeats from it, and a monthly or longer one falls on its day of the month.",
  ),
  firstDay: z.number().int().min(1).max(31).nullable().describe("semi_monthly only: the first day of the month (31 is the last day)."),
  secondDay: z.number().int().min(1).max(31).nullable().describe("semi_monthly only: the second day, at least a week later."),
  beforeWeekend: z.boolean().describe("semi_monthly only: a day on a weekend moves to the Friday before."),
  endDate: realDate("endDate").nullable().describe("YYYY-MM-DD, the last date it can fall on; null for none."),
  note: z.string().trim().max(250).nullable().describe("An empty string or null clears it."),
  autoPost: z.boolean().describe("Post each occurrence when due by itself (it then waits in Needs review), instead of waiting for Post or Skip."),
  cancelUrl: z.string().max(MAX_CANCEL_URL_LENGTH).nullable().describe("Bills only: where to cancel it (a link or a note)."),
  decideBy: realDate("decideBy").nullable().describe("Bills only: YYYY-MM-DD to decide by whether to keep it (a reminder is sent)."),
};

/** Only the keys that were given, so the shared schemas' `.strict()` sees no `undefined`s. */
function defined<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export const WRITE_TOOLS: McpToolDefinition[] = [
  defineTool({
    name: "add_transaction",
    title: "Add an entry",
    description:
      "Adds one expense, income or transfer to the log. It waits in Needs review until the person looks at it. Category and accounts can be given by name or id; left out, they are filled the way the website's Add card fills them (rules, past titles, the default account). An expense's positive amount is money out; a negative one is a refund. A transfer needs both accounts and moves money from `account` to `transferAccount`. Pass the same `idempotencyKey` when retrying so the entry is not added twice.",
    writes: true,
    input: z.object({
      type: z.enum(["expense", "income", "transfer"]),
      amountCents: z
        .number()
        .int()
        .refine((n) => n !== 0 && Math.abs(n) <= MAX_AMOUNT_CENTS, "amountCents is out of range")
        .describe("Integer cents: 1250 is 12.50."),
      title: z.string().trim().min(1).max(TRANSACTION_TITLE_MAX).describe("What it was, e.g. the payee."),
      date: realDate("date").optional().describe("YYYY-MM-DD. Today when left out."),
      postedDate: realDate("postedDate").optional().describe("YYYY-MM-DD the bank posted it, when that is known and differs from `date`."),
      note: z.string().trim().max(TRANSACTION_NOTE_MAX).optional(),
      category: z.string().trim().min(1).max(100).optional().describe("A category name."),
      categoryId: id.optional(),
      account: z.string().trim().min(1).max(100).optional().describe("An account name: where the money left, for a transfer."),
      accountId: id.optional(),
      transferAccount: z.string().trim().min(1).max(100).optional().describe("A transfer's other account: where the money went."),
      transferAccountId: id.optional(),
      tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
      idempotencyKey: z
        .string()
        .regex(IDEMPOTENCY_KEY_PATTERN, "idempotencyKey must be 16 to 100 letters, digits, '-' or '_'")
        .optional(),
    }),
    run: async (user, { idempotencyKey, ...fields }, caller) => {
      let keyId: string | undefined;
      if (idempotencyKey) {
        const claim = await claimIdempotencyKey(prisma, user.id, `mcp-${idempotencyKey}`);
        if (claim.status === "busy") return refuse("This entry is still being saved. Try again in a moment.");
        if (claim.status === "done") {
          const transaction = await getTransactionForApi(prisma, user.id, claim.transactionId);
          if (!transaction) return refuse("This entry was already added, and has since been deleted.");
          const { attachments: _attachments, ...rest } = transaction;
          return ok({ alreadyAdded: true, transaction: rest });
        }
        keyId = claim.keyId;
      }
      let result: Awaited<ReturnType<typeof createTransactionFromApi>>;
      try {
        // "api": not the person typing, so the entry waits in Needs review.
        result = await createTransactionFromApi(prisma, user, defined(fields), "api", { idempotencyKeyId: keyId });
      } catch (err) {
        if (keyId) await releaseIdempotencyKey(prisma, keyId);
        throw err;
      }
      if (!result.ok) {
        if (keyId) await releaseIdempotencyKey(prisma, keyId);
        return refuse(result.error);
      }
      if (result.transaction.type === "expense") scheduleBudgetAlertEmails(user.id);
      await audit(caller, "add_transaction", { type: "transaction", id: result.transaction.id }, { type: result.transaction.type });
      return ok({ transaction: result.transaction });
    },
  }),

  defineTool({
    name: "update_transaction",
    title: "Change an entry",
    description: [
      "Changes one entry: give only what changes. An entry waiting in Needs review keeps waiting.",
      "`amountCents` follows the entry's sign: an expense's positive amount is money out and a negative one a refund, income is positive, and a transfer's positive amount left `accountId`.",
      "A split expense takes its new amount with its lines. `splits` sends every line (two or more split it, one books it whole in that category) adding up to the amount. `owedShares` sends everyone who owes part of an expense back (an empty list removes them), with `paidCents` for what was paid in all; keep a share's `id` to keep whether it was paid back. A split expense cannot also have amounts owed.",
      "`type` makes it an expense, income or a transfer, on its own or with `categoryId` (of the new kind; left out, the catch-all \"Other\"), `transferAccountId` (when it becomes a transfer) or `amountCents`. Money keeps the way it moved: income becomes a refund, a refund becomes income, and an expense of money going out needs `amountCents` to become income. Making a paired transfer an expense or income counts both of its sides again.",
      "`unpair` (on its own) separates a transfer whose two sides are both in the log; each side then forgets its other account, which can be set again. A paired transfer's amount and accounts change only once it is unpaired.",
      "`tags` replaces the whole list.",
    ].join(" "),
    writes: true,
    replaces: true,
    input: z.object({
      transactionId: id,
      type: z.enum(["expense", "income", "transfer"]).optional().describe("Count it as this instead."),
      unpair: z.literal(true).optional().describe("Separate the two sides of a paired transfer."),
      amountCents: z
        .number()
        .int()
        .refine((n) => n !== 0 && Math.abs(n) <= MAX_AMOUNT_CENTS, "amountCents is out of range")
        .optional()
        .describe("Integer cents, with the entry's sign: 1250 is 12.50."),
      categoryId: id.optional(),
      accountId: id.nullable().optional().describe("The account it is booked on; for a transfer, where a positive amount left. null for none (not a transfer)."),
      transferAccountId: id.nullable().optional().describe("A transfer's other account; null clears it."),
      title: z.string().trim().max(TRANSACTION_TITLE_MAX).optional(),
      note: z.string().trim().max(TRANSACTION_NOTE_MAX).optional().describe("An empty string clears the note."),
      date: realDate("date").optional(),
      postedDate: realDate("postedDate").nullable().optional().describe("YYYY-MM-DD the bank posted it; null clears it."),
      tags: z.array(z.string().trim().min(1).max(50)).max(20).optional().describe("Every tag the entry should have."),
      splits: z
        .array(z.object({ categoryId: id, amountCents: z.number().int().refine((n) => n !== 0 && Math.abs(n) <= MAX_AMOUNT_CENTS, "amountCents is out of range") }))
        .min(1)
        .max(20)
        .optional()
        .describe("Expense only: every split line, adding up to the amount."),
      owedShares: z
        .array(
          z.object({
            id: id.optional().describe("A share already on the entry, to keep whether it was paid back."),
            name: z.string().trim().min(1).max(OWED_SHARE_NAME_MAX).describe("Who owes it."),
            amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS),
          }),
        )
        .max(20)
        .optional()
        .describe("Expense only: everyone who owes part of it back; an empty list removes them."),
      paidCents: z
        .number()
        .int()
        .refine((n) => n !== 0 && Math.abs(n) <= MAX_AMOUNT_CENTS, "paidCents is out of range")
        .optional()
        .describe("With owedShares: what was paid in all, their shares included. Left out, it stays."),
    }),
    run: async (user, { transactionId, type, unpair, ...fields }, caller) => {
      const changes = defined(fields);
      const changed = Object.keys(changes);
      if (unpair) {
        if (type || changed.length > 0) return refuse("Unpair on its own; then make other changes in a second call.");
        const result = await changeTransferFromApi(prisma, user.id, transactionId, "unpair");
        if (!result.ok) return refuse(result.error);
        await audit(caller, "update_transaction", { type: "transaction", id: transactionId }, { fields: ["unpair"] });
        const { attachments: _attachments, ...rest } = result.transaction;
        return ok({ transaction: rest });
      }

      if (type) {
        const alongside = changed.filter((key) => !["categoryId", "transferAccountId", "amountCents"].includes(key));
        if (alongside.length > 0) {
          return refuse("Change the type on its own (with categoryId, transferAccountId or amountCents); then make other changes in a second call.");
        }
        try {
          await prisma.$transaction((tx) =>
            changeEntryType(tx, {
              userId: user.id,
              transactionId,
              to: type.toUpperCase() as "EXPENSE" | "INCOME" | "TRANSFER",
              categoryId: changes.categoryId,
              transferAccountId: changes.transferAccountId,
              amountCents: changes.amountCents,
            }),
          );
        } catch (err) {
          if (err instanceof EntryTypeError) return refuse(err.message);
          throw err;
        }
        // Spending now, it may push a budget over.
        if (type === "expense") scheduleBudgetAlertEmails(user.id);
        await audit(caller, "update_transaction", { type: "transaction", id: transactionId }, { fields: [`type:${type}`, ...changed] });
        const transaction = await getTransactionForApi(prisma, user.id, transactionId);
        if (!transaction) return refuse("No entry with that id.");
        const { attachments: _attachments, ...rest } = transaction;
        return ok({ transaction: rest });
      }

      if (changed.length === 0) return refuse("Name at least one thing to change.");
      const result = await updateTransactionFromApi(prisma, user.id, transactionId, changes, { marksReviewed: false });
      if (!result.ok) return refuse(result.error);
      if (result.transaction.type === "expense") scheduleBudgetAlertEmails(user.id);
      await audit(caller, "update_transaction", { type: "transaction", id: result.transaction.id }, { fields: changed });
      return ok({ transaction: result.transaction });
    },
  }),

  defineTool({
    name: "remove_added_entry",
    title: "Take back an entry Claude added",
    description:
      "Removes one entry that was added with add_transaction and still waits in Needs review, to undo a mistake such as a duplicate. Nothing else can be removed: entries the person made or has reviewed, bills posted and bank rows booked stay (change those with update_transaction). The answer's `undoId` puts it back within 15 minutes, as the website's Undo does: call again with `undoId` instead of `transactionId`.",
    writes: true,
    replaces: true,
    input: z.object({
      transactionId: id.optional().describe("The entry to take back."),
      undoId: id.optional().describe("Put back an entry this tool removed in the last 15 minutes."),
    }),
    run: async (user, { transactionId, undoId }, caller) => {
      if (!transactionId === !undoId) return refuse("Give either `transactionId` or `undoId`.");
      if (undoId) {
        // Only what this tool took away: the website's own Undo covers the person's deletes.
        const removed = await prisma.auditLog.findFirst({
          where: { userId: user.id, action: AUDIT_ACTIONS.mcp_change, targetType: "transaction", metadataJson: { contains: `"undoId":"${undoId}"` } },
          select: { id: true },
        });
        if (!removed) return refuse("Nothing removed with that undoId.");
        const restored = await undoDeleteFromApi(prisma, user.id, undoId);
        if (!restored.ok) return refuse(restored.error);
        if (restored.type === "EXPENSE") scheduleBudgetAlertEmails(user.id);
        await audit(caller, "remove_added_entry", { type: "transaction", id: restored.transaction?.id ?? undoId }, { restored: undoId });
        if (!restored.transaction) return ok({ restored: true });
        const { attachments: _attachments, ...rest } = restored.transaction;
        return ok({ restored: true, transaction: rest });
      }

      const entry = await prisma.transaction.findFirst({ where: { id: transactionId, userId: user.id }, select: { id: true, needsReview: true } });
      if (!entry) return refuse("No entry with that id.");
      const added = await prisma.auditLog.findMany({
        where: { userId: user.id, action: AUDIT_ACTIONS.mcp_change, targetType: "transaction", targetId: entry.id },
        select: { metadataJson: true },
      });
      if (!added.some((row) => JSON.parse(row.metadataJson ?? "{}").tool === "add_transaction")) {
        return refuse("Only an entry added with add_transaction can be taken back. Change this one with update_transaction, or delete it on the website.");
      }
      if (!entry.needsReview) return refuse("The person has reviewed this entry since it was added, so it stays. They can delete it on the website.");
      const deleted = await deleteTransactionFromApi(prisma, user.id, entry.id);
      if (!deleted) return refuse("No entry with that id.");
      if (deleted.type === "expense") scheduleBudgetAlertEmails(user.id);
      await audit(caller, "remove_added_entry", { type: "transaction", id: entry.id }, { undoId: deleted.undoId });
      return ok({ removed: true, undoId: deleted.undoId, undoWithinMinutes: 15 });
    },
  }),

  defineTool({
    name: "post_or_skip_bill",
    title: "Post or skip a bill",
    description:
      "Settles the occurrence of a recurring rule that is due, as the website's Post and Skip buttons do: `post` adds the entry (it waits in Needs review), `skip` passes over this one, `already_logged` marks it as entered by hand. `expectedDate` is the occurrence's date from get_upcoming_bills (the rule's `nextExpectedDate`). For a bill that varies, `amountCents` posts what it came to this time; the rule's amount stays as it is.",
    writes: true,
    input: z.object({
      ruleId: id,
      expectedDate: realDate("expectedDate"),
      action: z.enum(["post", "skip", "already_logged"]),
      amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).optional().describe("post only: this time's amount in integer cents, positive."),
    }),
    run: async (user, { ruleId, expectedDate, action, amountCents }, caller) => {
      const params = { userId: user.id, recurringTransactionId: ruleId, expectedDate: dateFromYmd(expectedDate) };
      if (amountCents !== undefined && action !== "post") return refuse("Only a bill being posted takes an amount.");
      if (action !== "post") {
        try {
          await prisma.$transaction((tx) => skipRecurringOccurrence(tx, { ...params, reason: action === "skip" ? "skip_once" : "already_logged" }));
        } catch (err) {
          if (err instanceof RecurringOccurrenceError) return refuse(err.message);
          // Another entry already owns that date: the occurrence is settled either way.
          if (!isOccurrenceRace(err)) throw err;
        }
        await audit(caller, "post_or_skip_bill", { type: "recurring_transaction", id: ruleId }, { action, expectedDate });
        return ok({ outcome: action === "skip" ? "skipped" : "marked_already_logged" });
      }

      let transactionId: string | null = null;
      let outcome: PostOutcome;
      try {
        outcome = await prisma.$transaction((tx) =>
          postRecurringOccurrence(tx, {
            ...params,
            amountCents,
            // Claude posted it, not the person: it waits for them like an entry Claude adds.
            needsReview: true,
            onPosted: (posted) => {
              transactionId = posted;
            },
          }),
        );
      } catch (err) {
        if (err instanceof RecurringOccurrenceError) return refuse(err.message);
        if (!isOccurrenceRace(err)) throw err;
        outcome = "already_posted";
      }
      if (outcome !== "posted" || !transactionId) return ok({ outcome: "already_posted" });
      emitTransactionsCreated(user.id, [transactionId], "manual");
      scheduleBudgetAlertEmails(user.id);
      await audit(caller, "post_or_skip_bill", { type: "transaction", id: transactionId }, { action, ruleId, expectedDate, ...(amountCents !== undefined ? { amountCents } : {}) });
      return ok({ outcome: "posted", transactionId });
    },
  }),

  defineTool({
    name: "contribute_to_goal",
    title: "Add to a savings goal",
    description:
      "Records money put toward one savings goal that tracks amounts by hand (not one that follows an account's balance), or taken back out of it with a negative amount.",
    writes: true,
    input: z.object({
      goalId: id,
      amountCents: z
        .number()
        .int()
        .refine((n) => n !== 0 && Math.abs(n) <= MAX_AMOUNT_CENTS, "amountCents is out of range")
        .describe("Integer cents put toward the goal; negative takes money back out."),
    }),
    run: async (user, { goalId, amountCents }, caller) => {
      const result = await contributeFromApi(prisma, user.id, goalId, { amountCents });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "contribute_to_goal", { type: "savings_goal", id: goalId }, { amountCents });
      return ok({ ok: true });
    },
  }),

  defineTool({
    name: "add_goal",
    title: "Add a savings goal",
    description:
      "Adds a savings goal, as Settings → Savings goals does: a name, a target in integer cents, optionally a date to reach it by, and either an account whose balance it follows (`accountId`, one that holds money) or an amount saved so far that is then tracked by hand (`savedCents`). See get_goals_and_debts first so you do not add one that is already there.",
    writes: true,
    input: z.object({
      name: z.string().trim().min(1).max(80),
      targetCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS),
      targetDate: realDate("targetDate").optional().describe("YYYY-MM-DD to reach it by."),
      accountId: id.optional().describe("Follow this account's balance instead of tracking by hand."),
      savedCents: z.number().int().min(0).max(MAX_AMOUNT_CENTS).optional().describe("Hand-tracked only: saved so far."),
    }),
    run: async (user, args, caller) => {
      const result = await createGoalFromApi(prisma, user.id, defined(args));
      if (!result.ok) return refuse(result.error);
      await audit(caller, "add_goal", { type: "savings_goal", id: result.id }, {});
      return ok({ goalId: result.id });
    },
  }),

  defineTool({
    name: "update_goal",
    title: "Change a savings goal",
    description:
      "Changes one savings goal from get_goals_and_debts: its name, target, date (null for none), the account it follows (null to track it by hand from then on) or a hand-tracked goal's saved amount. Give only what changes. To add to or take from what is saved, use contribute_to_goal.",
    writes: true,
    replaces: true,
    input: z.object({
      goalId: id,
      name: z.string().trim().min(1).max(80).optional(),
      targetCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).optional(),
      targetDate: realDate("targetDate").nullable().optional(),
      accountId: id.nullable().optional(),
      savedCents: z.number().int().min(0).max(MAX_AMOUNT_CENTS).optional().describe("Hand-tracked only: the amount saved, replacing what is recorded."),
    }),
    run: async (user, { goalId, ...fields }, caller) => {
      const changes = defined(fields);
      if (Object.keys(changes).length === 0) return refuse("Name at least one thing to change.");
      const stored = await prisma.savingsGoal.findFirst({ where: { id: goalId, userId: user.id } });
      if (!stored) return refuse("No savings goal with that id.");
      const result = await updateGoalFromApi(prisma, user.id, goalId, {
        name: stored.name,
        targetCents: stored.targetCents,
        targetDate: stored.targetDate ? ymdFromDateUtc(stored.targetDate) : null,
        accountId: stored.accountId,
        ...changes,
      });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "update_goal", { type: "savings_goal", id: goalId }, { fields: Object.keys(changes) });
      return ok({ goalId });
    },
  }),

  defineTool({
    name: "mark_owed_paid",
    title: "Mark money owed as paid back",
    description:
      "Records that someone paid back what they owed on an expense (`paid: true`), or that they have not after all (`paid: false`), as Owed to you's Mark paid and Undo do. `shareId` is an item's `id` from get_owed_to_you. No total changes: their share already came out of the expense.",
    writes: true,
    replaces: true,
    input: z.object({ shareId: id, paid: z.boolean() }),
    run: async (user, { shareId, paid }, caller) => {
      if (!(await setOwedSharePaid(prisma, user.id, shareId, paid))) return refuse("No amount owed with that id.");
      await audit(caller, "mark_owed_paid", { type: "owed_share", id: shareId }, { paid });
      return ok({ shareId, paid });
    },
  }),

  defineTool({
    name: "add_plan",
    title: "Plan a one-off",
    description:
      "Adds a one-off plan, as the Add card's Plan tab does: an expense or income expected once on a date (a car repair in March, a tax refund in April). It shows in get_upcoming_bills and every forecast, and is settled by itself when a matching entry reaches the log. Take ids from list_accounts_and_categories; the category is of the plan's kind.",
    writes: true,
    input: z.object({
      type: z.enum(["expense", "income"]),
      name: z.string().trim().min(1).max(120),
      amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).describe("Integer cents, positive."),
      date: realDate("date").describe("YYYY-MM-DD it is expected."),
      accountId: id,
      categoryId: id,
      note: z.string().trim().max(250).optional(),
    }),
    run: async (user, args, caller) => {
      const result = await createPlanFromApi(prisma, user.id, defined(args));
      if (!result.ok) return refuse(result.error);
      await audit(caller, "add_plan", { type: "planned_transaction", id: result.id }, { type: args.type });
      return ok({ planId: result.id });
    },
  }),

  defineTool({
    name: "update_plan",
    title: "Change a one-off plan",
    description:
      "Changes one open plan from get_upcoming_bills (`plans`): give only what changes. Moving a plan whose date has passed to a later date is how to say it has not happened yet. A plan that already happened cannot change.",
    writes: true,
    replaces: true,
    input: z.object({
      planId: id,
      type: z.enum(["expense", "income"]).optional().describe("Changing it needs a categoryId of the new kind."),
      name: z.string().trim().min(1).max(120).optional(),
      amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).optional(),
      date: realDate("date").optional(),
      accountId: id.optional(),
      categoryId: id.optional(),
      note: z.string().trim().max(250).nullable().optional().describe("null or an empty string clears it."),
    }),
    run: async (user, { planId, ...fields }, caller) => {
      const changes = defined(fields);
      if (Object.keys(changes).length === 0) return refuse("Name at least one thing to change.");
      const stored = await prisma.plannedTransaction.findFirst({ where: { id: planId, userId: user.id } });
      if (!stored) return refuse("No plan with that id.");
      const result = await updatePlanFromApi(prisma, user.id, planId, {
        type: stored.type === "INCOME" ? "income" : "expense",
        name: stored.name,
        amountCents: stored.amountCents,
        date: ymdFromDateUtc(stored.date),
        accountId: stored.accountId,
        categoryId: stored.categoryId,
        note: stored.note,
        ...changes,
      });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "update_plan", { type: "planned_transaction", id: planId }, { fields: Object.keys(changes) });
      return ok({ planId });
    },
  }),

  defineTool({
    name: "record_plan",
    title: "Record a plan that happened",
    description:
      "Says yes to \"Did this happen?\" for one open plan: it becomes an entry in the log on the plan's date (or `date`), waiting in Needs review, and the plan is done. Only when the person says it happened; if the entry is already in the log, the plan settles by itself.",
    writes: true,
    input: z.object({ planId: id, date: realDate("date").optional().describe("YYYY-MM-DD it happened, if not the plan's date.") }),
    run: async (user, { planId, date }, caller) => {
      let recorded: Awaited<ReturnType<typeof recordPlannedTransaction>>;
      try {
        recorded = await recordPlannedTransaction(prisma, user.id, planId, date ?? null, { needsReview: true });
      } catch (err) {
        if (err instanceof PlanError) return refuse(err.message);
        throw err;
      }
      emitTransactionsCreated(user.id, [recorded.transactionId], "manual");
      if (recorded.type === "EXPENSE") scheduleBudgetAlertEmails(user.id);
      await audit(caller, "record_plan", { type: "transaction", id: recorded.transactionId }, { planId });
      return ok({ transactionId: recorded.transactionId });
    },
  }),

  defineTool({
    name: "record_investment",
    title: "Record investment activity",
    description: [
      "Records one thing on the Investments card, by `kind`:",
      "`contribution` or `withdrawal` of `amountCents` on `date` into or out of an investment account (`accountId`); a contribution that would go over the year's TFSA, RRSP or FHSA room is refused with what it would cost, and is saved only when sent again with `overRoom: true` after the person says so.",
      "`value`: what an account's holdings were worth (`amountCents`) on `date`, for its return.",
      "`room`: the room CRA reports for `accountType` (TFSA, RRSP or FHSA) in `year` (`amountCents`, negative for an excess), replacing that year's figure.",
      "`count_transfer`: count a transfer into a registered account (`transactionId`, a get_investments activity of kind transfer) toward its room, once.",
      "See get_investments first.",
    ].join(" "),
    writes: true,
    replaces: true,
    input: z.object({
      kind: z.enum(["contribution", "withdrawal", "value", "room", "count_transfer"]),
      accountId: id.optional(),
      amountCents: z.number().int().min(-MAX_AMOUNT_CENTS).max(MAX_AMOUNT_CENTS).optional().describe("Integer cents."),
      date: realDate("date").optional().describe("YYYY-MM-DD."),
      note: z.string().trim().max(250).optional(),
      overRoom: z.literal(true).optional().describe("contribution only: save it even though it goes over the room, once the person agreed."),
      accountType: z.enum(REGISTERED_ACCOUNT_TYPES).optional(),
      year: z.number().int().min(2009).max(2100).optional(),
      transactionId: id.optional(),
    }),
    run: async (user, { kind, ...fields }, caller) => {
      const given = defined(fields);
      const allowed: Record<typeof kind, string[]> = {
        contribution: ["accountId", "amountCents", "date", "note", "overRoom"],
        withdrawal: ["accountId", "amountCents", "date", "note"],
        value: ["accountId", "amountCents", "date", "note"],
        room: ["accountType", "year", "amountCents"],
        count_transfer: ["transactionId"],
      };
      const stray = Object.keys(given).filter((key) => !allowed[kind].includes(key));
      if (stray.length > 0) return refuse(`${kind} does not take ${stray.map((key) => `\`${key}\``).join(", ")}.`);
      const missing = allowed[kind].filter((key) => !["note", "overRoom"].includes(key) && !(key in given));
      if (missing.length > 0) return refuse(`${kind} needs ${missing.map((key) => `\`${key}\``).join(", ")}.`);

      let result;
      if (kind === "contribution" || kind === "withdrawal") {
        result = await saveInvestmentFlowFromApi(prisma, user.id, null, {
          accountId: given.accountId,
          direction: kind,
          amountCents: given.amountCents,
          date: given.date,
          note: given.note ?? null,
          ...(given.overRoom ? { overRoom: true } : {}),
        });
      } else if (kind === "value") {
        result = await saveInvestmentValueFromApi(prisma, user.id, null, {
          accountId: given.accountId,
          totalValueCents: given.amountCents,
          date: given.date,
          note: given.note ?? null,
        });
      } else if (kind === "room") {
        result = await setRoomFromApi(prisma, user.id, { accountType: given.accountType, year: given.year, roomCents: given.amountCents });
      } else {
        result = await countTransferFromApi(prisma, user.id, given.transactionId!);
      }
      if (!result.ok) {
        return refuse(result.status === 409 ? `${result.error} Ask the person; if they still want it recorded, send it again with overRoom: true.` : result.error);
      }
      await audit(caller, "record_investment", { type: kind === "room" ? "contribution_room" : "investment", id: result.id ?? `${given.accountType}-${given.year}` }, { kind });
      return ok({ kind, ...(result.id ? { id: result.id } : {}) });
    },
  }),

  defineTool({
    name: "dismiss_insight",
    title: "Dismiss an insight",
    description:
      "Hides one insight by its `key` from get_insights_and_score: `snooze` brings it back in 30 days, `forever` until it is restored. `restore` lists a hidden one (get_insights_and_score's `insights.hidden`) again.",
    writes: true,
    input: z.object({ key: z.string().trim().min(1).max(300), mode: z.enum(["snooze", "forever", "restore"]) }),
    run: async (user, args, caller) => {
      if (args.mode === "restore") {
        await restoreInsight(user.id, args.key);
        await audit(caller, "dismiss_insight", { type: "insight", id: args.key }, { mode: "restore" });
        return ok({ ok: true });
      }
      const parsed = parseDismissBody(args);
      if (!parsed.ok) return refuse(parsed.error);
      await dismissInsight(user, parsed.value.key, parsed.value.mode);
      await audit(caller, "dismiss_insight", { type: "insight", id: parsed.value.key }, { mode: parsed.value.mode });
      return ok({ ok: true });
    },
  }),

  defineTool({
    name: "close_month",
    title: "Close or reopen a month",
    description:
      "Marks a month reviewed on the monthly review page (`closed: true`), or reopens it. A month that has not started cannot be closed. See get_reports with report \"month\" first.",
    writes: true,
    input: z.object({ month: z.string().regex(YM, "month must be YYYY-MM"), closed: z.boolean() }),
    run: async (user, args, caller) => {
      const body = parseCloseBody(args, reviewMonth(null, user.timezone).currentYm);
      if (!body.ok) return refuse(body.error);
      if (body.closed) await closeMonth(prisma, user.id, body.month);
      else await reopenMonth(prisma, user.id, body.month);
      await audit(caller, "close_month", { type: "month", id: body.month }, { closed: body.closed });
      return ok({ month: body.month, closed: body.closed });
    },
  }),

  defineTool({
    name: "add_recurring_rule",
    title: "Add a recurring bill, pay or transfer",
    description:
      "Adds a recurring rule, as the website's Recurring card does: a bill (expense), pay (income) or transfer that repeats. Take ids from list_accounts_and_categories. A bill or pay needs `categoryId` (a category of its kind); a transfer needs `transferAccountId`. It shows in get_upcoming_bills and waits for Post or Skip on each date, unless `autoPost` is on. Check with get_upcoming_bills first that it is not there already.",
    writes: true,
    input: z.object(ruleFields).partial({
      categoryId: true,
      transferAccountId: true,
      firstDay: true,
      secondDay: true,
      beforeWeekend: true,
      endDate: true,
      note: true,
      autoPost: true,
      cancelUrl: true,
      decideBy: true,
    }),
    run: async (user, args, caller) => {
      const result = await createRuleFromApi(prisma, user.id, defined(args));
      if (!result.ok) return refuse(result.error);
      await audit(caller, "add_recurring_rule", { type: "recurring_transaction", id: result.id }, { type: args.type, cadence: args.cadence });
      return ok({ rule: await ruleAsListed(user, result.id) });
    },
  }),

  defineTool({
    name: "update_recurring_rule",
    title: "Change a recurring bill, pay or transfer",
    description:
      "Changes one recurring rule; its id and current settings are in get_upcoming_bills (`recurring.rules`, and `recurring.paused` for the ones turned off). Give only what changes; the rest stays. To move a monthly bill to another day, set `nextExpectedDate` to its next date on that day. `status`: `paused` turns the rule off, `active` turns it back on, `cancelled` records a bill as cancelled with the provider (it turns off and Insights counts the saving). Changing `type` needs a `categoryId` of the new kind, or `transferAccountId` for a transfer. Entries it already posted are not changed, and rules cannot be deleted here.",
    writes: true,
    replaces: true,
    input: z
      .object(ruleFields)
      .partial()
      .extend({ ruleId: id, status: z.enum(["active", "paused", "cancelled"]).optional() }),
    run: async (user, { ruleId, status, cancelUrl, decideBy, ...fields }, caller) => {
      const stored = await storedRuleBody(prisma, user.id, ruleId);
      if (!stored) return refuse("No recurring rule with that id.");
      const changes = defined(fields);
      const cancelChanged = cancelUrl !== undefined || decideBy !== undefined;
      const changed = [...Object.keys(changes), ...(cancelUrl !== undefined ? ["cancelUrl"] : []), ...(decideBy !== undefined ? ["decideBy"] : [])];
      if (changed.length === 0 && !status) return refuse("Name at least one thing to change.");

      if (changed.length > 0) {
        const body = {
          ...stored.body,
          ...changes,
          // Sent only when one changes, with the other as stored, so neither is cleared by accident.
          ...(cancelChanged
            ? {
                cancelUrl: cancelUrl !== undefined ? cancelUrl : stored.cancel.cancelUrl,
                decideBy: decideBy !== undefined ? decideBy : stored.cancel.decideBy,
              }
            : {}),
        };
        const result = await updateRuleFromApi(prisma, user.id, ruleId, body);
        if (!result.ok) return refuse(result.error);
      }
      if (status) {
        try {
          if (status === "cancelled") await cancelSubscription(prisma, user.id, ruleId);
          else await setRecurringRuleEnabled(prisma, user.id, ruleId, status === "active");
        } catch (err) {
          return refuse(ruleRefusal(err).error);
        }
      }
      await audit(caller, "update_recurring_rule", { type: "recurring_transaction", id: ruleId }, { fields: changed, ...(status ? { status } : {}) });
      return ok({ rule: await ruleAsListed(user, ruleId) });
    },
  }),

  defineTool({
    name: "decide_bank_row",
    title: "Add, link, pair or ignore a bank row",
    description:
      "Decides one row from get_review_queue, as the website's queue buttons do. Only decide rows the person asked you to. `add` books it as a new entry, with the row's proposed category unless `categoryId` is given; `countAs` books it as an expense, income or transfer instead of what the sync guessed; booked as a transfer, `transferAccountId` names its other account (left out, the one a rule gives it, `asTransfer.transferAccount`, if any). `link` joins it to an entry already in the log (`transactionId`, usually the row's `match`), so nothing is counted twice. `pair` books it and another row as the two sides of one transfer between the person's accounts (`peerRowId`, usually the row's `transferPair.id`). `ignore` takes it out of the queue for good. An entry you add, link or pair is flagged Needs review so the person can check it. One row (or one pair) per call.",
    writes: true,
    // `ignore` cannot be taken back from the website.
    replaces: true,
    input: z.object({
      rowId: id.describe("The row's `id` from get_review_queue."),
      decision: z.enum(["add", "link", "pair", "ignore"]),
      countAs: z.enum(["expense", "income", "transfer"]).optional().describe("add only: book it as this instead of the row's `type`."),
      categoryId: id.optional().describe("add only: the category, of the kind it is booked as. Left out, the row's proposal."),
      transferAccountId: id.optional().describe("add as a transfer only: the account on the other side."),
      transactionId: id.optional().describe("link only: the entry in the log it is."),
      peerRowId: id.optional().describe("pair only: the row for the other side of the transfer."),
    }),
    run: async (user, { rowId, peerRowId, ...body }, caller) => {
      if (body.decision === "pair") {
        if (!peerRowId) return refuse("Give `peerRowId`, the row for the other side of the transfer.");
        let legIds: [string, string];
        try {
          legIds = await pairStagedTransfers(user.id, rowId, peerRowId);
        } catch (err) {
          if (err instanceof ReviewDecisionError) return refuse(err.message);
          throw err;
        }
        await prisma.transaction.updateMany({ where: { id: { in: legIds }, userId: user.id }, data: { needsReview: true } });
        await audit(caller, "decide_bank_row", { type: "transaction", id: legIds[0] }, { decision: "pair", stagedIds: [rowId, peerRowId], transactionIds: legIds });
        return ok({ decision: "pair", transactionIds: legIds });
      }
      if (peerRowId) return refuse("`peerRowId` goes with the pair decision only.");
      if (body.transferAccountId && body.decision !== "add") return refuse("`transferAccountId` goes with adding a row as a transfer only.");
      const parsed = parseDecisionBody(defined(body));
      if (!parsed.ok) return refuse(parsed.error);
      let transactionId: string | null;
      try {
        ({ transactionId } = await decideStagedRow(user.id, rowId, parsed.value));
      } catch (err) {
        if (err instanceof ReviewDecisionError) return refuse(err.message);
        throw err;
      }
      // A person looks at what Claude booked, as they would at an entry it added.
      if (transactionId) await prisma.transaction.updateMany({ where: { id: transactionId, userId: user.id }, data: { needsReview: true } });
      await audit(
        caller,
        "decide_bank_row",
        transactionId ? { type: "transaction", id: transactionId } : { type: "plaid_staged_transaction", id: rowId },
        { decision: body.decision, stagedId: rowId, ...(body.transferAccountId ? { transferAccountId: body.transferAccountId } : {}) },
      );
      if (!transactionId) return ok({ decision: body.decision });
      const transaction = await getTransactionForApi(prisma, user.id, transactionId);
      if (!transaction) return ok({ decision: body.decision, transactionId });
      const { attachments: _attachments, ...rest } = transaction;
      return ok({ decision: body.decision, transaction: rest });
    },
  }),

  defineTool({
    name: "decide_bank_change",
    title: "Take or decline a bank's change",
    description:
      "Settles one of get_review_queue's `revisions`: the bank changed an entry that is already in the log, usually its amount. `take` gives the entry the bank's values (it is then flagged Needs review); `keep` keeps what the person has. Only when the person says which.",
    writes: true,
    replaces: true,
    input: z.object({ revisionId: id.describe("The revision's `id` from get_review_queue."), action: z.enum(["take", "keep"]) }),
    run: async (user, { revisionId, action }, caller) => {
      // Only a change waiting in the queue: taking the bank's values on any other row would undo the person's edits.
      const waiting = await prisma.plaidStagedTransaction.findFirst({
        where: { id: revisionId, userId: user.id, revisedAfterResolveAt: { not: null } },
        select: { resolvedTransactionId: true },
      });
      if (!waiting) return refuse("No bank change waiting with that id.");
      try {
        if (action === "take") await applyStagedRevision(user.id, revisionId);
        else await dismissStagedRevision(user.id, revisionId);
      } catch (err) {
        if (err instanceof ReviewDecisionError) return refuse(err.message);
        throw err;
      }
      const transactionId = waiting.resolvedTransactionId;
      if (action === "take" && transactionId) {
        await prisma.transaction.updateMany({ where: { id: transactionId, userId: user.id }, data: { needsReview: true } });
      }
      await audit(caller, "decide_bank_change", { type: "plaid_staged_transaction", id: revisionId }, { action, transactionId });
      return ok({ action, transactionId });
    },
  }),

  defineTool({
    name: "add_rule",
    title: "Add a rule",
    description:
      "Adds a rule to Settings → Rules, after the others: entries and bank rows whose title matches get its category, new title, tag or account from then on, or are booked as a transfer (at least one). `match` is contains (default), is or starts_with; any one of `texts` matching is enough. `markAsTransfer` books them as transfers between the person's accounts, so it sets no category; `transferAccountId` names the transfer's other account. Nothing already in the log changes; the answer says how many past entries it would match. See get_rules first so you do not add one that is already there.",
    writes: true,
    input: z.object({
      texts: z.array(z.string().trim().min(1).max(200)).min(1).max(20).describe("Title texts to match; any one is enough."),
      match: z.enum(["contains", "is", "starts_with"]).optional(),
      type: z.enum(["expense", "income"]).optional().describe("Only entries of this type. Left out, both."),
      accountId: id.optional().describe("Only entries in this account."),
      categoryId: id.optional().describe("The category it sets."),
      rename: z.string().trim().min(1).max(200).optional().describe("The title it sets."),
      tag: z.string().trim().min(1).max(50).optional().describe("A tag it adds."),
      setAccountId: id.optional().describe("The account it books matching entries to instead of their own (where a transfer it marks leaves)."),
      markAsTransfer: z.literal(true).optional().describe("Book matching entries as transfers between the person's accounts."),
      transferAccountId: id.optional().describe("With markAsTransfer: the transfer's other account."),
    }),
    run: async (user, args, caller) => {
      const result = await createTransactionRuleFromApi(prisma, user.id, defined(args));
      if (!result.ok) return refuse(result.error);
      await audit(caller, "add_rule", { type: "transaction_rule", id: result.id }, { texts: args.texts.length, ...(args.markAsTransfer ? { markAsTransfer: true } : {}) });
      const found = await loadAppRule(prisma, user, result.id, false, "connector");
      return ok({ rule: found?.rule ?? { id: result.id }, pastEntriesItWouldMatch: result.matches });
    },
  }),

  defineTool({
    name: "update_rule",
    title: "Change a rule",
    description:
      "Changes one rule from get_rules: turn it on or off, change what it matches or sets, or move it to `position` in the order the rules run (1 runs first). Give only what changes; null clears `type`, `accountId`, `categoryId`, `rename`, `tag`, `setAccountId` or `transferAccountId`. `markAsTransfer: true` books matching entries as transfers (send `categoryId: null` with it if the rule sets a category); `false` stops that and forgets the other account. Settings only the website edits (`alsoOnWebsite`) are kept. Nothing already in the log changes.",
    writes: true,
    replaces: true,
    input: z.object({
      ruleId: id,
      enabled: z.boolean().optional(),
      texts: z.array(z.string().trim().min(1).max(200)).min(1).max(20).optional(),
      match: z.enum(["contains", "is", "starts_with"]).optional(),
      type: z.enum(["expense", "income"]).nullable().optional(),
      accountId: id.nullable().optional(),
      categoryId: id.nullable().optional(),
      rename: z.string().trim().max(200).nullable().optional(),
      tag: z.string().trim().max(50).nullable().optional(),
      setAccountId: id.nullable().optional().describe("The account it books matching entries to; null stops that."),
      markAsTransfer: z.boolean().optional().describe("Book matching entries as transfers between the person's accounts, or (false) stop."),
      transferAccountId: id.nullable().optional().describe("With markAsTransfer: the transfer's other account; null for none."),
      position: z.number().int().min(1).max(1000).optional().describe("Where it runs in the order, from 1 (first)."),
    }),
    run: async (user, { ruleId, position, ...fields }, caller) => {
      const changes = defined(fields);
      if (Object.keys(changes).length === 0 && position === undefined) return refuse("Name at least one thing to change.");
      if (Object.keys(changes).length > 0) {
        const result = await patchTransactionRuleFromApi(prisma, user.id, ruleId, changes);
        if (!result.ok) return refuse(result.error);
      }
      if (position !== undefined) {
        const found = await loadAppRule(prisma, user, ruleId, false, "connector");
        if (!found) return refuse("No rule with that id.");
        // Settings → Rules' arrows, one step at a time, to the place asked (or the end of the list).
        let at = found.rule.position;
        while (at !== position) {
          const moved = await moveTransactionRuleFromApi(prisma, user.id, ruleId, { direction: position < at ? "up" : "down" });
          if (!moved.ok) return refuse(moved.error);
          if (moved.position === at) break;
          at = moved.position;
        }
      }
      await audit(caller, "update_rule", { type: "transaction_rule", id: ruleId }, { fields: [...Object.keys(changes), ...(position !== undefined ? ["position"] : [])] });
      const found = await loadAppRule(prisma, user, ruleId, false, "connector");
      return ok({ rule: found?.rule ?? { id: ruleId } });
    },
  }),

  defineTool({
    name: "add_category",
    title: "Add a category",
    description:
      "Adds an expense or income category, as Settings → Categories does, optionally with a monthly budget from this month on. Refused when one of that kind already has the name.",
    writes: true,
    input: z.object({
      name: z.string().trim().min(1).max(100),
      kind: z.enum(["expense", "income"]),
      limitCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).optional().describe("Expense only: a monthly budget, in integer cents."),
    }),
    run: async (user, args, caller) => {
      const result = await createCategoryFromApi(prisma, user, defined(args));
      if (!result.ok) return refuse(result.error);
      await audit(caller, "add_category", { type: "category", id: result.id }, { kind: args.kind });
      return ok({ category: { id: result.id, name: args.name, kind: args.kind } });
    },
  }),

  defineTool({
    name: "update_category",
    title: "Change a category",
    description:
      "Renames a category, puts it in a group (an empty string takes it out), or marks it a need or a want (null goes back to the guess from its name). A name another category of the same kind already has is refused: merging is done on the website.",
    writes: true,
    replaces: true,
    input: z.object({
      categoryId: id,
      name: z.string().trim().min(1).max(100).optional(),
      groupName: z.string().trim().max(100).optional(),
      spendingRole: z.enum(["need", "want"]).nullable().optional(),
    }),
    run: async (user, { categoryId, ...fields }, caller) => {
      const changes = defined(fields);
      if (Object.keys(changes).length === 0) return refuse("Name at least one thing to change.");
      const result = await patchCategoryFromApi(prisma, user, categoryId, changes, { allowMerge: false });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "update_category", { type: "category", id: categoryId }, { fields: Object.keys(changes) });
      return ok({ ok: true, categoryId });
    },
  }),

  defineTool({
    name: "update_tag",
    title: "Rename a tag",
    description:
      "Renames one tag from list_accounts_and_categories; its entries, rules and saved searches keep it. A name another tag already has is refused: merging two tags is done on the website.",
    writes: true,
    replaces: true,
    input: z.object({ tagId: id, name: z.string().trim().min(1).max(50) }),
    run: async (user, { tagId, name }, caller) => {
      const result = await patchTagFromApi(prisma, user.id, tagId, { name }, { allowMerge: false });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "update_tag", { type: "tag", id: tagId }, {});
      return ok({ tagId, name });
    },
  }),

  defineTool({
    name: "set_budget",
    title: "Set a budget",
    description:
      "Sets an expense category's monthly budget from this month on, turns rollover (unspent budget carries into next month) on or off, or sets its yearly budget from this year on. Amounts are integer cents. Removing a budget is done on the website. See get_budgets first.",
    writes: true,
    replaces: true,
    input: z.object({
      categoryId: id,
      monthlyCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).optional(),
      rollover: z.boolean().optional(),
      yearlyCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).optional(),
    }),
    run: async (user, { categoryId, ...fields }, caller) => {
      const changes = defined(fields);
      if (Object.keys(changes).length === 0) return refuse("Name at least one thing to change.");
      const result = await patchBudgetFromApi(prisma, user, categoryId, changes);
      if (!result.ok) return refuse(result.error);
      await audit(caller, "set_budget", { type: "category", id: categoryId }, changes);
      return ok({ ok: true, categoryId, ...changes });
    },
  }),

  defineTool({
    name: "cover_budget",
    title: "Cover an overspent budget",
    description:
      "Covers an expense category's overage this month from other budgets' room, as the Budgets card's Cover dialog does: its budget goes up and each source's goes down by the amounts given, for this month on. Refused when a source has less room left than asked, the total is more than the overage, or the category is not over. See get_budgets first.",
    writes: true,
    replaces: true,
    input: z.object({
      categoryId: id.describe("The overspent category."),
      from: z
        .array(z.object({ categoryId: id, amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS) }))
        .min(1)
        .max(50)
        .describe("Each budget to take room from, and how much in integer cents."),
    }),
    run: async (user, { categoryId, from }, caller) => {
      const result = await coverBudgetFromApi(prisma, user, categoryId, { from });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "cover_budget", { type: "category", id: categoryId }, { from });
      return ok({ ok: true, categoryId, coveredCents: from.reduce((sum, row) => sum + row.amountCents, 0) });
    },
  }),

  defineTool({
    name: "set_safe_to_spend",
    title: "Change Safe to spend settings",
    description:
      "Changes how Safe to spend is worked out, as its card does: `bufferDays` also holds back next month's bills due within that many days (rent on the 1st, seen from the 28th; null turns it off), and `zeroBased` shows \"To assign\" instead (every dollar of income given a budget). get_month_summary shows the current settings and the number.",
    writes: true,
    replaces: true,
    input: z.object({
      bufferDays: z.number().int().min(1).max(60).nullable().optional(),
      zeroBased: z.boolean().optional(),
    }),
    run: async (user, args, caller) => {
      const changes = defined(args);
      if (Object.keys(changes).length === 0) return refuse("Name at least one thing to change.");
      const result = await patchSafeToSpendSettingsFromApi(prisma, user.id, changes);
      if (!result.ok) return refuse(result.error);
      await audit(caller, "set_safe_to_spend", { type: "user", id: user.id }, changes);
      const settings = await serializeSafeToSpendSettings(prisma, user);
      return ok({ bufferDays: settings.bufferDays, zeroBased: settings.zeroBased });
    },
  }),

  defineTool({
    name: "add_account",
    title: "Add an account",
    description: "Adds an account by hand, as Settings → Accounts does, in the home currency. Bank-linked accounts are connected on the website.",
    writes: true,
    input: z.object({ name: z.string().trim().min(2).max(80), type: z.enum(AccountType) }),
    run: async (user, args, caller) => {
      const result = await createAccountFromApi(prisma, user, args, caller.headers);
      if (!result.ok) return refuse(result.error);
      await audit(caller, "add_account", { type: "account", id: result.id }, { accountType: args.type });
      return ok({ account: { id: result.id, name: args.name, type: args.type } });
    },
  }),

  defineTool({
    name: "update_account",
    title: "Change an account's settings",
    description:
      "Changes Settings → Accounts' fields for one account: name, type, currency (only while it holds no money in another), whether it counts as savings, a card's credit limit and payment due day, a card's, loan's or mortgage's yearly interest rate in basis points (19.99% is 1999) and minimum monthly payment, and archived (hidden from pickers; refused while a recurring rule uses it). Null clears a limit, due day, rate or minimum. See list_accounts_and_categories for the current settings.",
    writes: true,
    replaces: true,
    input: z.object({
      accountId: id,
      name: z.string().trim().min(2).max(80).optional(),
      type: z.enum(AccountType).optional(),
      currency: z.string().regex(/^[A-Za-z]{3}$/, "currency is a 3-letter code").optional(),
      countsAsSavings: z.boolean().optional(),
      creditLimitCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).nullable().optional(),
      paymentDueDay: z.number().int().min(1).max(31).nullable().optional(),
      interestRateBps: z.number().int().min(0).max(10_000).nullable().optional(),
      minimumPaymentCents: z.number().int().min(0).max(MAX_AMOUNT_CENTS).nullable().optional(),
      archived: z.boolean().optional(),
    }),
    run: async (user, { accountId, ...fields }, caller) => {
      const changes = defined(fields);
      if (Object.keys(changes).length === 0) return refuse("Name at least one thing to change.");
      const result = await patchAccountFromApi(prisma, user.id, accountId, changes, caller.headers);
      if (!result.ok) return refuse(result.error);
      await audit(caller, "update_account", { type: "account", id: accountId }, { fields: Object.keys(changes) });
      return ok({ ok: true, accountId });
    },
  }),

  defineTool({
    name: "record_account_balance",
    title: "Record an account balance",
    description:
      "Records what an account held on a day, as the person's own balance (Settings → Accounts): negative if overdrawn, and for a card or loan what is owed, as a positive number. A second balance for the same day replaces the first. Not after today.",
    writes: true,
    replaces: true,
    input: z.object({
      accountId: id,
      balanceCents: z.number().int().min(-MAX_AMOUNT_CENTS).max(MAX_AMOUNT_CENTS),
      date: realDate("date").optional().describe("YYYY-MM-DD. Today when left out."),
    }),
    run: async (user, { accountId, balanceCents, date }, caller) => {
      const today = currentYmdInTimeZone(user.timezone);
      const parsed = parseBalanceBody({ balanceCents, date: date ?? today }, today);
      if (!parsed.ok) return refuse(parsed.error);
      const outcome = await recordManualBalance(prisma, user.id, accountId, parsed.value);
      if (outcome === "not_found") return refuse("No account with that id.");
      if (outcome === "archived") return refuse("This account is archived, so its balance is no longer tracked.");
      await audit(caller, "record_account_balance", { type: "account", id: accountId }, { date: parsed.value.date });
      return ok({ ok: true, accountId, balanceCents, date: parsed.value.date });
    },
  }),
];
