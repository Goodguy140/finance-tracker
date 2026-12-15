import type { User } from "@prisma/client";
import { z } from "zod";
import { loadAppAccountPage, loadAppNetWorth, registerMonths } from "@/lib/api-v1/accounts";
import { loadAppBillsForecast, parseForecastQuery } from "@/lib/api-v1/bills-forecast";
import { loadAppBudgets } from "@/lib/api-v1/budgets";
import { loadAppBudgetSuggestions } from "@/lib/api-v1/category-edits";
import { serializeCategoryTrend, serializeMerchant } from "@/lib/api-v1/category-merchant";
import { serializeDebtPayoff } from "@/lib/api-v1/debt-payoff";
import { serializeGoals } from "@/lib/api-v1/goals";
import { loadAppInsights, loadAppScore } from "@/lib/api-v1/insights";
import { loadAppInvestments } from "@/lib/api-v1/investments";
import { serializeMonthReview } from "@/lib/api-v1/month-review";
import { loadAppOwedToYou } from "@/lib/api-v1/owed";
import { parseAppPeriod } from "@/lib/api-v1/period";
import { loadAppPlans } from "@/lib/api-v1/planned";
import { loadAppRecurring } from "@/lib/api-v1/recurring";
import { loadAppRules, loadRuleSuggestions } from "@/lib/api-v1/transaction-rules";
import { reportsPeriodKey, serializeReports } from "@/lib/api-v1/reports";
import { reviewQueueForApi } from "@/lib/api-v1/review-queue";
import { serializeSafeToSpendSettings } from "@/lib/api-v1/safe-to-spend";
import { loadAppSpending, type SpendingChoice } from "@/lib/api-v1/spending";
import { loadAppSummary } from "@/lib/api-v1/summary";
import { getTransactionForApi, listTransactionsWhere, transactionPageForApi } from "@/lib/api-v1/transactions";
import { serializeYearEnd } from "@/lib/api-v1/year-end";
import { ymdFromDateUtc } from "@/lib/date-only";
import { loadDebtPayoff } from "@/lib/debt-payoff-data";
import { homeCurrencyOf } from "@/lib/home-currency";
import { merchantKeyFor } from "@/lib/insights/util";
import type { ActivityTrail } from "@/lib/mcp/activity";
import { currentYmdInTimeZone } from "@/lib/period-month";
import { prisma } from "@/lib/prisma";
import { loadCategoryTrend, loadMerchantActivity } from "@/lib/reports/category-merchant-data";
import { loadMonthReview } from "@/lib/reports/month-review-data";
import { loadReportsOverview } from "@/lib/reports/overview";
import { loadYearEndReport } from "@/lib/reports/year-summary-data";
import { loadSavingsGoals } from "@/lib/savings-goals-data";
import { transactionTotalsWhere } from "@/lib/search/search-data";

/**
 * The connector's read tools. Each one is the loader a `/api/v1` route or a website page already
 * uses, so an answer here is the number the person sees there. Every query is the signed-in
 * person's own: nothing here takes a user id from the caller.
 */

/** An answer, or a refusal to hand back to the model as a tool error. */
export type ToolOutcome = { ok: true; data: unknown } | { ok: false; error: string };

/**
 * Who is calling, for the audit log a write leaves. `trail` collects what each audit row names,
 * for the call's line in the person's AI activity log (`src/lib/mcp/activity.ts`).
 */
export type ToolCaller = { user: User; connectionId: string; app: string; headers: Headers; trail?: ActivityTrail };

export type McpToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject<Shape>;
  /** Write tools need `finance:write` as well as `finance:read`, and are limited harder. */
  writes?: true;
  /** For a write tool, whether it replaces something the person had (MCP `destructiveHint`). */
  replaces?: boolean;
  /**
   * The `ui://` view an MCP Apps host draws the answer in (`src/lib/mcp/chart-view.ts`). The answer
   * then goes out as `structuredContent` too, which the view reads; hosts without views get the text.
   */
  view?: string;
  run: (user: User, args: z.infer<z.ZodObject<Shape>>, caller: ToolCaller) => Promise<ToolOutcome>;
};

export const ok = (data: unknown): ToolOutcome => ({ ok: true, data });
export const refuse = (error: string): ToolOutcome => ({ ok: false, error });

export const YM = /^\d{4}-\d{2}$/;
export const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const id = z.string().min(1).max(100);

/** The dashboard's period filter, as the phone's screens take it. */
export const periodShape = {
  month: z.string().regex(YM, "month must be YYYY-MM").optional().describe("A month as YYYY-MM. This month when left out."),
  range: z
    .enum(["month", "ytd", "custom"])
    .optional()
    .describe("month (the default), ytd for the year to date through `month`, or custom with `from` and `to`."),
  from: z.string().regex(YMD, "from must be YYYY-MM-DD").optional().describe("First day of a custom range, YYYY-MM-DD."),
  to: z.string().regex(YMD, "to must be YYYY-MM-DD").optional().describe("Last day of a custom range, YYYY-MM-DD, included."),
};

export function queryOf(values: Record<string, string | number | boolean | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) params.set(key, String(value));
  return params;
}

export function periodOf(user: User, args: { month?: string; range?: string; from?: string; to?: string }) {
  return parseAppPeriod(queryOf(args), user.timezone);
}

export function defineTool<Shape extends z.ZodRawShape>(tool: McpToolDefinition<Shape>): McpToolDefinition {
  return tool as unknown as McpToolDefinition;
}

const define = defineTool;

export const READ_TOOLS: McpToolDefinition[] = [
  define({
    name: "list_accounts_and_categories",
    title: "Accounts, categories and tags",
    description:
      "The person's accounts (type, currency, latest balance and their settings), categories (expense, income or transfer, with their group and need or want) and tags. Call this first to turn names into the ids the other tools filter by.",
    input: z.object({}),
    run: async (user) => {
      const [accounts, categories, tags] = await Promise.all([
        prisma.account.findMany({
          where: { userId: user.id },
          orderBy: [{ archived: "asc" }, { name: "asc" }],
          include: { balanceSnapshots: { orderBy: { date: "desc" }, take: 1 } },
        }),
        prisma.category.findMany({
          where: { userId: user.id },
          orderBy: [{ kind: "asc" }, { name: "asc" }],
          select: { id: true, name: true, kind: true, groupName: true, spendingRole: true },
        }),
        prisma.tag.findMany({
          where: { userId: user.id },
          select: { id: true, name: true, _count: { select: { transactions: true } } },
        }),
      ]);
      return ok({
        homeCurrency: homeCurrencyOf(user.countryCode),
        accounts: accounts.map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          currency: a.currency,
          archived: a.archived,
          countsAsSavings: a.countsAsSavings,
          creditLimitCents: a.creditLimitCents,
          paymentDueDay: a.paymentDueDay,
          interestRateBps: a.interestRateBps,
          minimumPaymentCents: a.minimumPaymentCents,
          latestBalance: a.balanceSnapshots[0]
            ? { cents: a.balanceSnapshots[0].balanceCents, date: ymdFromDateUtc(a.balanceSnapshots[0].date) }
            : null,
        })),
        categories: categories.map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.kind.toLowerCase(),
          group: c.groupName,
          spendingRole: c.spendingRole?.toLowerCase() ?? null,
        })),
        tags: tags
          .map((t) => ({ id: t.id, name: t.name, entries: t._count.transactions }))
          .sort((a, b) => b.entries - a.entries || a.name.localeCompare(b.name)),
      });
    },
  }),

  define({
    name: "get_month_summary",
    title: "This month at a glance",
    description:
      "This month so far: safe to spend (or to assign, for zero-based budgets), spent against budget, budgets to watch, bills and pay coming up in the next 7 days, and how many entries wait for review. Always the current month; use get_spending_breakdown or get_budgets for other periods.",
    input: z.object({}),
    run: async (user) => {
      const [summary, safeToSpend] = await Promise.all([loadAppSummary(user), serializeSafeToSpendSettings(prisma, user)]);
      return ok({ ...summary, safeToSpendSettings: { bufferDays: safeToSpend.bufferDays, zeroBased: safeToSpend.zeroBased } });
    },
  }),

  define({
    name: "search_transactions",
    title: "Search transactions",
    description:
      "Entries in the log, newest first, with how many match and what they add up to (spent and received in the home currency; transfers are counted, not summed). Filter by words or an amount (`query` matches titles, notes, the bank's text and amounts), dates, type, account, category, tag or whether an entry still needs review. An account finds a transfer under either of its two accounts (`accountId` where a positive amount left, `transferAccountId` the other side). Pass `cursor` from the last answer for the next page.",
    input: z.object({
      query: z.string().trim().min(1).max(100).optional().describe("Words or an amount, e.g. \"coffee\" or \"12.50\"."),
      from: z.string().regex(YMD, "from must be YYYY-MM-DD").optional().describe("On or after this day, YYYY-MM-DD."),
      to: z.string().regex(YMD, "to must be YYYY-MM-DD").optional().describe("On or before this day, YYYY-MM-DD."),
      type: z.enum(["expense", "income", "transfer"]).optional(),
      accountId: id.optional(),
      categoryId: id.optional().describe("The entry's own category; split lines in other categories are not matched."),
      tagId: id.optional(),
      needsReview: z.boolean().optional().describe("true: only entries no one has looked at yet."),
      limit: z.number().int().min(1).max(100).optional().describe("Rows per page, at most 100 (default 50)."),
      cursor: id.optional(),
    }),
    run: async (user, args) => {
      const filter = {
        q: args.query,
        from: args.from,
        to: args.to,
        type: args.type,
        accountId: args.accountId,
        categoryId: args.categoryId,
        tagId: args.tagId,
        needsReview: args.needsReview === undefined ? undefined : (String(args.needsReview) as "true" | "false"),
      };
      if (filter.from && filter.to && filter.from > filter.to) return refuse("`from` must be on or before `to`.");
      const where = listTransactionsWhere(user.id, filter);
      const currency = homeCurrencyOf(user.countryCode);
      const [page, totals] = await Promise.all([
        transactionPageForApi(prisma, user.id, where, args.limit ?? 50, args.cursor),
        args.cursor ? null : transactionTotalsWhere(prisma, where, currency),
      ]);
      if (!page.ok) return refuse(page.error);
      return ok({ currency, totals, transactions: page.transactions, nextCursor: page.nextCursor });
    },
  }),

  define({
    name: "get_transaction",
    title: "One transaction",
    description: "One entry in full: amount, dates, category, accounts, split lines, tags, note, who owes part of it back, and whether a bank verified it.",
    input: z.object({ transactionId: id }),
    run: async (user, args) => {
      const transaction = await getTransactionForApi(prisma, user.id, args.transactionId);
      if (!transaction) return refuse("No entry with that id.");
      // Receipts are files with more personal detail than an answer needs: only how many there are.
      const { attachments: _attachments, ...rest } = transaction;
      return ok({ transaction: rest });
    },
  }),

  define({
    name: "get_spending_breakdown",
    title: "Spending by category",
    description:
      "Spending for a month, the year to date or a custom range: by category and group, day by day against the expected pace, and compared with last month or the 3-month average. Home currency only.",
    input: z.object({
      ...periodShape,
      compareWith: z.enum(["none", "last-month", "three-month-average"]).optional(),
    }),
    run: async (user, args) => {
      const parsed = periodOf(user, args);
      if (!parsed.ok) return refuse(parsed.error);
      const choice: SpendingChoice = args.compareWith ? { compareWith: args.compareWith } : {};
      return ok(await loadAppSpending(user, parsed.period, choice));
    },
  }),

  define({
    name: "get_budgets",
    title: "Budgets",
    description:
      "Each category's budget against what was spent for a month, the year to date or a custom range (rollover included), with the totals and yearly budgets kept as sinking funds. `suggest: true` adds the website's Suggest budgets: a monthly amount per expense category from the last 3 and the last 6 full months (the typical month, spikes passed over), with each month's spend and average income.",
    input: z.object({
      ...periodShape,
      suggest: z.boolean().optional().describe("Also return suggested monthly budgets from recent spending."),
    }),
    run: async (user, { suggest, ...period }) => {
      const parsed = periodOf(user, period);
      if (!parsed.ok) return refuse(parsed.error);
      const [budgets, suggestions] = await Promise.all([
        loadAppBudgets(user, parsed.period),
        suggest ? loadAppBudgetSuggestions(prisma, user) : null,
      ]);
      return ok(suggestions ? { ...budgets, suggestions } : budgets);
    },
  }),

  define({
    name: "get_upcoming_bills",
    title: "Upcoming bills and pay",
    description:
      "Bills, pay and planned entries due in the next 30, 60 or 90 days, day by day with a running net, plus every recurring rule: `recurring.rules` (on, soonest first) and `recurring.paused` (turned off), each with its id and settings (amount, cadence, next date, account and category ids, whether it posts by itself). `plans` lists every open one-off plan, however far off, with its id; one that is `pastDue` waits for record_plan or a new date.",
    input: z.object({
      days: z.union([z.literal(30), z.literal(60), z.literal(90)]).optional().describe("How far ahead: 30 (default), 60 or 90 days."),
      includeTransfers: z.boolean().optional().describe("Count recurring transfers between accounts (default true)."),
    }),
    run: async (user, args) => {
      const parsed = parseForecastQuery(queryOf({ days: args.days, transfers: args.includeTransfers }));
      if (!parsed.ok) return refuse(parsed.error);
      const [forecast, recurring, plans] = await Promise.all([
        loadAppBillsForecast(prisma, user, parsed),
        loadAppRecurring(user),
        loadAppPlans(prisma, user.id, currentYmdInTimeZone(user.timezone)),
      ]);
      return ok({ forecast, recurring, plans: plans.plans });
    },
  }),

  define({
    name: "get_net_worth",
    title: "Net worth and balances",
    description:
      "Net worth with each account's latest balance and its history. Give `accountId` for one account's page instead: its balance over time and its register of entries.",
    input: z.object({
      accountId: id.optional(),
      months: z.union([z.literal(3), z.literal(12)]).optional().describe("With accountId: months of register to include, 3 (default) or 12."),
    }),
    run: async (user, args) => {
      if (!args.accountId) return ok(await loadAppNetWorth(user));
      const page = await loadAppAccountPage(user, args.accountId, registerMonths(args.months ? String(args.months) : null));
      return page ? ok(page) : refuse("No account with that id.");
    },
  }),

  define({
    name: "get_reports",
    title: "Reports",
    description:
      "The Reports pages. `overview`: income against spending by month, year over year, top payees, savings and projected balances, for the last 12 months (default), a year (`period` YYYY) or a custom `from`/`to`, optionally for one tag. `year`: the year-end summary for `year`. `month`: the monthly review for `month` (what changed, what to look at, whether it was closed).",
    input: z.object({
      report: z.enum(["overview", "year", "month"]),
      period: z.string().regex(/^(12m|\d{4})$/, "period is 12m or a year, YYYY").optional().describe("overview: 12m (default) or a year, YYYY."),
      from: z.string().regex(YMD, "from must be YYYY-MM-DD").optional().describe("overview: first day of a custom range."),
      to: z.string().regex(YMD, "to must be YYYY-MM-DD").optional().describe("overview: last day of a custom range."),
      tagId: id.optional().describe("overview: only entries with this tag."),
      year: z.string().regex(/^\d{4}$/, "year is YYYY").optional().describe("year: which year (default this one)."),
      month: z.string().regex(YM, "month must be YYYY-MM").optional().describe("month: which month (default last month)."),
    }),
    run: async (user, args) => {
      if (args.report === "year") return ok(serializeYearEnd(await loadYearEndReport(user, args.year)));
      if (args.report === "month") return ok(serializeMonthReview(await loadMonthReview(user, args.month ?? null, prisma)));
      const tag = args.tagId ? await prisma.tag.findFirst({ where: { id: args.tagId, userId: user.id }, select: { id: true } }) : null;
      if (args.tagId && !tag) return refuse("No tag with that id.");
      const key = reportsPeriodKey(queryOf({ period: args.period, from: args.from, to: args.to }));
      return ok(serializeReports(await loadReportsOverview(user, key, tag?.id ?? null)));
    },
  }),

  define({
    name: "get_category_or_payee_trend",
    title: "Category or payee over time",
    description:
      "How one category (by `categoryId`) or one payee (by name, e.g. \"Tim Hortons\", or the key get_reports gave it) has moved over time: month by month, averages, and for a category its budget.",
    input: z.object({ categoryId: id.optional(), payee: z.string().trim().min(1).max(100).optional() }),
    run: async (user, args) => {
      if (!args.categoryId === !args.payee) return refuse("Give either `categoryId` or `payee`.");
      if (args.categoryId) {
        const loaded = await loadCategoryTrend(user, args.categoryId);
        return loaded ? ok(serializeCategoryTrend(loaded)) : refuse("No category with that id.");
      }
      const payee = args.payee!;
      const loaded =
        (await loadMerchantActivity(user, payee)) ?? (await loadMerchantActivity(user, merchantKeyFor({ title: payee, merchantName: null })));
      return loaded ? ok(serializeMerchant(loaded)) : refuse("Nothing found from that payee.");
    },
  }),

  define({
    name: "get_insights_and_score",
    title: "Insights and financial score",
    description: "The Insights page: what the app noticed (unusual spending, new subscriptions, budget pace and so on) and the 0-100 financial score with what drives it.",
    input: z.object({}),
    run: async (user) => {
      const [insights, score] = await Promise.all([loadAppInsights(user), loadAppScore(user)]);
      return ok({ insights, score });
    },
  }),

  define({
    name: "get_goals_and_debts",
    title: "Savings goals and debt payoff",
    description:
      "Savings goals with progress and what each needs per month, and the debt payoff plan (order, payoff dates, interest). `monthlyPaymentCents` tries the plan with a different total monthly payment.",
    input: z.object({
      monthlyPaymentCents: z.number().int().min(1).max(100_000_000).optional(),
    }),
    run: async (user, args) => {
      const [goals, debts] = await Promise.all([loadSavingsGoals(user), loadDebtPayoff(user, args.monthlyPaymentCents ?? null)]);
      return ok({ goals: serializeGoals(goals), debtPayoff: serializeDebtPayoff(debts) });
    },
  }),

  define({
    name: "get_investments",
    title: "Investments and contribution room",
    description:
      "The Investments card: this year's TFSA, RRSP and FHSA room (what is left, what went in, any over-contribution, and the figures entered from CRA), each investment account's value and return this year and over 12 months, and recent contributions, withdrawals and portfolio values, plus transfers into a registered account not yet counted toward room (`kind: transfer`). record_investment adds to it.",
    input: z.object({}),
    run: async (user) => ok(await loadAppInvestments(prisma, user)),
  }),

  define({
    name: "get_owed_to_you",
    title: "Money owed to you",
    description:
      "What people owe the person back, as the Expense Log's Owed to you lists it: every share still outstanding and those paid back in the last 30 days, each with its `id`, who owes it, and the expense it is on. mark_owed_paid records one paid back; update_transaction's `owedShares` adds or changes them on an expense.",
    input: z.object({}),
    run: async (user) => ok(await loadAppOwedToYou(prisma, user.id, homeCurrencyOf(user.countryCode))),
  }),

  define({
    name: "get_review_queue",
    title: "Bank rows waiting for review",
    description:
      "Transactions the bank sent that the person has not added, linked or ignored yet, each with its `id`, the category the app proposes, the other account a rule gives it as a transfer (`asTransfer.transferAccount`), the entry it may already be (`match`), and changes the bank made to entries already in the log. decide_bank_row decides a row when the person asks you to.",
    input: z.object({}),
    run: async (user) => {
      const queue = await reviewQueueForApi(prisma, user.id);
      return ok({
        total: queue.total,
        rows: queue.rows,
        revisions: queue.revisions,
        banks: queue.banks.map((bank) => ({ name: bank.name, lastSyncedAt: bank.lastSyncedAt, attention: bank.attention?.message ?? null })),
      });
    },
  }),

  define({
    name: "get_rules",
    title: "Rules",
    description:
      "The person's rules from Settings → Rules, in the order they run (`position`, from 1): which titles each matches (`match` and `texts`, any one is enough), whether it is on, and what it sets (category, new title, tag, the account it books to as `setAccountId`, and `markAsTransfer` with the transfer's other account as `transferAccountId`). Each setting comes from the first enabled rule that matches and sets it (every match adds its tag), so order matters; update_rule's `position` moves one. `alsoOnWebsite` names settings only the website edits. `suggest: true` adds Settings → Rules' suggestions: expense titles the person always files under one category that no rule decides yet, worth a rule.",
    input: z.object({ suggest: z.boolean().optional().describe("Also return suggested rules learned from past entries.") }),
    run: async (user, { suggest }) => {
      const [rules, suggestions] = await Promise.all([loadAppRules(prisma, user, "connector"), suggest ? loadRuleSuggestions(prisma, user.id) : null]);
      return ok(suggestions ? { ...rules, suggestions } : rules);
    },
  }),
];
