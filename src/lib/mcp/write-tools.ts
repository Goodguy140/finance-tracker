import { z } from "zod";
import { claimIdempotencyKey, IDEMPOTENCY_KEY_PATTERN, releaseIdempotencyKey } from "@/lib/api-v1/idempotency";
import { contributeFromApi } from "@/lib/api-v1/goals";
import { parseDismissBody } from "@/lib/api-v1/insights";
import { parseCloseBody } from "@/lib/api-v1/month-review";
import { createTransactionFromApi, getTransactionForApi, updateTransactionFromApi } from "@/lib/api-v1/transactions";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { scheduleBudgetAlertEmails } from "@/lib/budget-alert-dispatch";
import { dateFromYmd, ymdFromDateUtc } from "@/lib/date-only";
import { dismissInsight } from "@/lib/insights/dismiss";
import { defineTool, type McpToolDefinition, type ToolCaller, type ToolOutcome } from "@/lib/mcp/read-tools";
import { MAX_AMOUNT_CENTS } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { isOccurrenceRace, postRecurringOccurrence, RecurringOccurrenceError, type PostOutcome } from "@/lib/recurring-post";
import { skipRecurringOccurrence } from "@/lib/recurring-skip";
import { closeMonth, reopenMonth, reviewMonth } from "@/lib/reports/month-review-data";
import { TRANSACTION_NOTE_MAX, TRANSACTION_TITLE_MAX } from "@/lib/text-limits";
import { emitTransactionsCreated } from "@/lib/webhooks";

/**
 * The connector's write tools, for a connection the person allowed to make changes
 * (`finance:write`). Each is one small change to one thing, through the same code the phone
 * app's route for it runs, and each leaves an `mcp_change` row in the audit log. None deletes,
 * changes an amount or an account, decides a bank row, or touches settings. An entry Claude
 * adds waits in Needs review, and editing one does not count as a person looking at it.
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

/** One `mcp_change` row: which tool, from which app and connection, on what. */
async function audit(caller: ToolCaller, tool: string, target: { type: string; id: string }, metadata: Record<string, unknown>) {
  await recordAuditLog(prisma, {
    userId: caller.user.id,
    action: AUDIT_ACTIONS.mcp_change,
    targetType: target.type,
    targetId: target.id,
    metadata: { via: "mcp", tool, app: caller.app, connectionId: caller.connectionId, ...metadata },
    headers: caller.headers,
  });
}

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
    description:
      "Changes one entry's category, tags, note, title or date. Amounts, accounts and split lines stay as they are (change those on the website). `tags` replaces the whole list. An entry waiting in Needs review keeps waiting.",
    writes: true,
    replaces: true,
    input: z.object({
      transactionId: id,
      categoryId: id.optional(),
      title: z.string().trim().max(TRANSACTION_TITLE_MAX).optional(),
      note: z.string().trim().max(TRANSACTION_NOTE_MAX).optional().describe("An empty string clears the note."),
      date: realDate("date").optional(),
      tags: z.array(z.string().trim().min(1).max(50)).max(20).optional().describe("Every tag the entry should have."),
    }),
    run: async (user, { transactionId, ...fields }, caller) => {
      const changes = defined(fields);
      const changed = Object.keys(changes);
      if (changed.length === 0) return refuse("Name at least one thing to change.");
      const result = await updateTransactionFromApi(prisma, user.id, transactionId, changes, { marksReviewed: false });
      if (!result.ok) return refuse(result.error);
      if (result.transaction.type === "expense") scheduleBudgetAlertEmails(user.id);
      await audit(caller, "update_transaction", { type: "transaction", id: result.transaction.id }, { fields: changed });
      return ok({ transaction: result.transaction });
    },
  }),

  defineTool({
    name: "post_or_skip_bill",
    title: "Post or skip a bill",
    description:
      "Settles the occurrence of a recurring rule that is due, as the website's Post and Skip buttons do: `post` adds the entry, `skip` passes over this one, `already_logged` marks it as entered by hand. `expectedDate` is the occurrence's date from get_upcoming_bills (the rule's `nextExpectedDate`).",
    writes: true,
    input: z.object({
      ruleId: id,
      expectedDate: realDate("expectedDate"),
      action: z.enum(["post", "skip", "already_logged"]),
    }),
    run: async (user, { ruleId, expectedDate, action }, caller) => {
      const params = { userId: user.id, recurringTransactionId: ruleId, expectedDate: dateFromYmd(expectedDate) };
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
      await audit(caller, "post_or_skip_bill", { type: "transaction", id: transactionId }, { action, ruleId, expectedDate });
      return ok({ outcome: "posted", transactionId });
    },
  }),

  defineTool({
    name: "contribute_to_goal",
    title: "Add to a savings goal",
    description: "Records money put toward one savings goal that tracks amounts by hand (not one that follows an account's balance).",
    writes: true,
    input: z.object({
      goalId: id,
      amountCents: z.number().int().min(1).max(MAX_AMOUNT_CENTS).describe("Integer cents put toward the goal."),
    }),
    run: async (user, { goalId, amountCents }, caller) => {
      const result = await contributeFromApi(prisma, user.id, goalId, { amountCents });
      if (!result.ok) return refuse(result.error);
      await audit(caller, "contribute_to_goal", { type: "savings_goal", id: goalId }, { amountCents });
      return ok({ ok: true });
    },
  }),

  defineTool({
    name: "dismiss_insight",
    title: "Dismiss an insight",
    description:
      "Hides one insight by its `key` from get_insights_and_score: `snooze` brings it back in 30 days, `forever` until it is restored from the Insights page.",
    writes: true,
    input: z.object({ key: z.string().trim().min(1).max(300), mode: z.enum(["snooze", "forever"]) }),
    run: async (user, args, caller) => {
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
];
