import type { User } from "@prisma/client";
import { z } from "zod";
import { loadAppAccountPage, loadAppNetWorth, type AppNetWorth } from "@/lib/api-v1/accounts";
import { loadAppBudgets } from "@/lib/api-v1/budgets";
import { serializeCategoryTrend, serializeMerchant } from "@/lib/api-v1/category-merchant";
import { reportsPeriodKey, serializeReports } from "@/lib/api-v1/reports";
import { loadAppSpending, type AppSpending } from "@/lib/api-v1/spending";
import { formatYmShortLabel } from "@/lib/dashboard-period";
import { merchantKeyFor } from "@/lib/insights/util";
import { CHART_VIEW_URI } from "@/lib/mcp/chart-view";
import { defineTool, id, ok, periodOf, periodShape, queryOf, refuse, type McpToolDefinition } from "@/lib/mcp/read-tools";
import { formatCurrency } from "@/lib/money";
import { loadCategoryTrend, loadMerchantActivity } from "@/lib/reports/category-merchant-data";
import { loadReportsOverview } from "@/lib/reports/overview";

/**
 * `show_chart`: one of the website's charts, drawn in the chat by an MCP Apps host (Claude on the
 * web, desktop and phone) from the `ui://` view in `chart-view.ts`. Each chart is built from the
 * same loader the matching read tool uses, so it shows the number the person sees on the website.
 * The view only draws what this module hands it: four plot forms, every amount in cents.
 */

export const CHART_KINDS = ["spending_by_category", "spending_pace", "budgets", "income_vs_spending", "net_worth", "trend"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/** A line or column series. `reference` draws it dashed and quiet: an expected pace or a budget, not money moved. */
export type ChartSeries = { name: string; values: (number | null)[]; style?: "reference" };

export type ChartPlot =
  | { form: "columns"; labels: string[]; fullLabels: string[]; series: ChartSeries[] }
  | { form: "lines"; labels: string[]; fullLabels: string[]; series: ChartSeries[] }
  | { form: "bars"; rows: { label: string; cents: number }[] }
  | { form: "budgets"; rows: { label: string; spentCents: number; limitCents: number }[] };

export type ChartSpec = {
  chart: ChartKind;
  title: string;
  subtitle: string;
  currency: string;
  /** The one number the chart leads with, and a line under it. */
  headline: { label: string; cents: number; detail: string | null } | null;
  /** What the chart leaves out, when it leaves something out. */
  note: string | null;
  plot: ChartPlot;
};

/** Rows in a bar chart before the rest fold into one. A chat card is not a report page. */
export const MAX_CHART_ROWS = 12;
const OTHER = "Other categories";

const anyValue = (values: readonly (number | null)[]) => values.some((v) => v !== null);

export function spendingByCategoryChart(spending: AppSpending): ChartSpec {
  const slices = spending.categories.slices;
  // Biggest first; the rest and Savings (not a category) stay at the end, as the pie keeps them.
  const ranked = slices.filter((s) => s.kind === "category").sort((a, b) => b.cents - a.cents);
  const tail = slices.filter((s) => s.kind !== "category");
  let rows = ranked.map((s) => ({ label: s.name, cents: s.cents }));
  let otherCents = tail.filter((s) => s.kind === "other").reduce((sum, s) => sum + s.cents, 0);
  const savings = tail.filter((s) => s.kind === "savings").map((s) => ({ label: s.name, cents: s.cents }));
  const room = MAX_CHART_ROWS - savings.length - (otherCents !== 0 || rows.length > MAX_CHART_ROWS - savings.length ? 1 : 0);
  if (rows.length > room) {
    otherCents += rows.slice(room).reduce((sum, r) => sum + r.cents, 0);
    rows = rows.slice(0, room);
  }
  if (otherCents !== 0) rows.push({ label: OTHER, cents: otherCents });
  return {
    chart: "spending_by_category",
    title: spending.categories.grouped ? "Spending by category group" : "Spending by category",
    subtitle: spending.period.label,
    currency: spending.currency,
    headline: { label: "Spent", cents: spending.categories.totalCents, detail: null },
    note: savings.length > 0 ? "Savings is money moved into savings accounts, not spending, and is left out of the total." : null,
    plot: { form: "bars", rows: [...rows, ...savings] },
  };
}

export function spendingPaceChart(spending: AppSpending): ChartSpec {
  const { cumulative, currency } = spending;
  const days = cumulative.days;
  const series: ChartSeries[] = [{ name: "Spent", values: days.map((d) => d.totalCents) }];
  const expected = days.map((d) => d.expectedCents);
  if (anyValue(expected)) series.push({ name: "Expected", values: expected, style: "reference" });
  const comparison = days.map((d) => d.comparisonCents);
  if (spending.compareWith !== "none" && anyValue(comparison)) {
    series.push({ name: spending.compareWith === "last-month" ? "Last month" : "3-month average", values: comparison });
  }
  const gap = cumulative.expectedGapCents;
  return {
    chart: "spending_pace",
    title: "Spending so far",
    subtitle: spending.period.label,
    currency,
    headline: {
      label: "Spent so far",
      cents: cumulative.totalCents,
      detail:
        gap === null || gap === undefined || gap === 0
          ? null
          : `${formatCurrency(Math.abs(gap), currency)} ${gap > 0 ? "over" : "under"} the expected pace`,
    },
    note: null,
    plot: { form: "lines", labels: days.map((d) => d.label), fullLabels: days.map((d) => d.fullLabel), series },
  };
}

type AppBudgets = Awaited<ReturnType<typeof loadAppBudgets>>;

export function budgetsChart(budgets: AppBudgets): ChartSpec {
  // The fullest first: the ones worth a look.
  const sorted = [...budgets.budgets].sort((a, b) => (b.percentUsed ?? 0) - (a.percentUsed ?? 0) || b.spentCents - a.spentCents);
  const shown = sorted.slice(0, MAX_CHART_ROWS);
  return {
    chart: "budgets",
    title: "Budgets",
    subtitle: budgets.period.label,
    currency: budgets.currency,
    headline: {
      label: "Spent",
      cents: budgets.totalSpentCents,
      detail: `of ${formatCurrency(budgets.totalLimitCents, budgets.currency)} budgeted`,
    },
    note: sorted.length > shown.length ? `The ${shown.length} fullest of ${sorted.length} budgets.` : null,
    plot: { form: "budgets", rows: shown.map((b) => ({ label: b.categoryName, spentCents: b.spentCents, limitCents: b.limitCents })) },
  };
}

type AppReports = ReturnType<typeof serializeReports>;

export function incomeVsSpendingChart(reports: AppReports): ChartSpec {
  const { months, totals, currency } = reports;
  const net = totals.netCents;
  return {
    chart: "income_vs_spending",
    title: "Income and spending",
    subtitle: reports.period.label,
    currency,
    headline: { label: net >= 0 ? "Left over" : "Overspent", cents: Math.abs(net), detail: null },
    note: reports.otherCurrencyNote || null,
    plot: {
      form: "columns",
      labels: months.map((m) => m.label),
      fullLabels: months.map((m) => formatYmShortLabel(m.ym)),
      series: [
        { name: "Income", values: months.map((m) => m.incomeCents) },
        { name: "Spending", values: months.map((m) => m.spendingCents) },
      ],
    },
  };
}

export function netWorthChart(worth: AppNetWorth): ChartSpec {
  return {
    chart: "net_worth",
    title: "Net worth",
    subtitle: "Month-end, over the last year",
    currency: worth.currency,
    headline: { label: "Net worth", cents: worth.netCents, detail: null },
    note: worth.accounts.some((a) => !a.counted) ? "Accounts in another currency are left out." : null,
    plot: {
      form: "lines",
      labels: worth.points.map((p) => p.label),
      fullLabels: worth.points.map((p) => formatYmShortLabel(p.ym)),
      series: [{ name: "Net worth", values: worth.points.map((p) => p.netCents) }],
    },
  };
}

type AppAccountPage = NonNullable<Awaited<ReturnType<typeof loadAppAccountPage>>>;

export function accountBalanceChart(page: AppAccountPage): ChartSpec {
  const owed = page.liability;
  return {
    chart: "net_worth",
    title: page.account.name,
    subtitle: owed ? "What is owed at each month's end" : "Balance at each month's end",
    currency: page.account.currency,
    headline: page.balance ? { label: owed ? "Owed" : "Balance", cents: page.balance.cents, detail: `on ${page.balance.date}` } : null,
    note: null,
    plot: {
      form: "lines",
      labels: page.history.map((h) => h.label),
      fullLabels: page.history.map((h) => formatYmShortLabel(h.ym)),
      series: [{ name: owed ? "Owed" : "Balance", values: page.history.map((h) => h.cents) }],
    },
  };
}

export function categoryTrendChart(trend: ReturnType<typeof serializeCategoryTrend>): ChartSpec {
  const income = trend.kind === "income";
  const series: ChartSeries[] = [{ name: income ? "Received" : "Spent", values: trend.months.map((m) => m.cents) }];
  const budget = trend.months.map((m) => m.budgetCents);
  if (anyValue(budget)) series.push({ name: "Budget", values: budget, style: "reference" });
  return {
    chart: "trend",
    title: trend.name,
    subtitle: "Month by month",
    currency: trend.currency,
    headline: trend.averageCents === null ? null : { label: "Average a month", cents: trend.averageCents, detail: null },
    note: null,
    plot: {
      form: "columns",
      labels: trend.months.map((m) => m.label),
      fullLabels: trend.months.map((m) => formatYmShortLabel(m.month)),
      series,
    },
  };
}

export function payeeTrendChart(payee: ReturnType<typeof serializeMerchant>): ChartSpec {
  const series: ChartSeries[] = [{ name: "Spent", values: payee.months.map((m) => m.spentCents) }];
  if (payee.months.some((m) => m.receivedCents > 0)) series.push({ name: "Received", values: payee.months.map((m) => m.receivedCents) });
  return {
    chart: "trend",
    title: payee.label,
    subtitle: `Since ${payee.firstDate}`,
    currency: payee.currency,
    headline: { label: "Spent in all", cents: payee.spentCents, detail: `${payee.count} ${payee.count === 1 ? "entry" : "entries"}` },
    note: null,
    plot: {
      form: "columns",
      labels: payee.months.map((m) => m.label),
      fullLabels: payee.months.map((m) => formatYmShortLabel(m.month)),
      series,
    },
  };
}

/** Why there is nothing to draw, or null when there is. */
export function emptyChartReason(spec: ChartSpec): string | null {
  const { plot } = spec;
  const empty =
    plot.form === "bars" || plot.form === "budgets"
      ? plot.rows.length === 0
      : plot.labels.length === 0 || plot.series.every((s) => s.values.every((v) => v === null || v === 0));
  if (!empty) return null;
  switch (spec.chart) {
    case "budgets":
      return "Nothing to chart: no budgets are set for that period.";
    case "net_worth":
      return "Nothing to chart: no balances are recorded yet.";
    default:
      return "Nothing to chart: there is nothing in that period yet.";
  }
}

const chartInput = z.object({
  chart: z.enum(CHART_KINDS),
  ...periodShape,
  compareWith: z.enum(["none", "last-month", "three-month-average"]).optional().describe("spending_pace: a line to compare with."),
  period: z.string().regex(/^(12m|\d{4})$/, "period is 12m or a year, YYYY").optional().describe("income_vs_spending: 12m (default) or a year, YYYY."),
  accountId: id.optional().describe("net_worth: one account's balance instead."),
  categoryId: id.optional().describe("trend: the category."),
  payee: z.string().trim().min(1).max(100).optional().describe("trend: the payee, e.g. \"Tim Hortons\"."),
});

type ChartArgs = z.infer<typeof chartInput>;

export const SHOW_CHART_TOOL: McpToolDefinition = defineTool({
  name: "show_chart",
  title: "Show a chart",
  view: CHART_VIEW_URI,
  description: [
    "Draws one of the website's charts in the chat, for when the person would rather see it than read it. Apps that can't draw it get the same numbers as text.",
    "`spending_by_category`: what went where (month, ytd or custom range, like get_spending_breakdown).",
    "`spending_pace`: spending through the month against the expected pace (and `compareWith` last month or the 3-month average).",
    "`budgets`: each budget's spent against its limit, the fullest first.",
    "`income_vs_spending`: income and spending by month for the last 12 months (`period` 12m), a year (`period` YYYY) or `from`/`to`.",
    "`net_worth`: month-end net worth over the last year, or one account's balance with `accountId`.",
    "`trend`: one category (`categoryId`) or payee (`payee`) month by month.",
    "Say in a sentence what the chart shows; don't read every number back.",
  ].join(" "),
  input: chartInput,
  run: async (user, args) => {
    const built = await buildChart(user, args);
    if (!built.ok) return refuse(built.error);
    const empty = emptyChartReason(built.spec);
    return empty ? refuse(empty) : ok(built.spec);
  },
});


async function buildChart(user: User, args: ChartArgs): Promise<{ ok: true; spec: ChartSpec } | { ok: false; error: string }> {
  const built = (spec: ChartSpec) => ({ ok: true as const, spec });
  const fail = (error: string) => ({ ok: false as const, error });
  switch (args.chart) {
    case "spending_by_category":
    case "spending_pace":
    case "budgets": {
      const parsed = periodOf(user, args);
      if (!parsed.ok) return fail(parsed.error);
      if (args.chart === "budgets") return built(budgetsChart(await loadAppBudgets(user, parsed.period)));
      const choice = args.chart === "spending_pace" && args.compareWith ? { compareWith: args.compareWith } : {};
      const spending = await loadAppSpending(user, parsed.period, choice);
      return built(args.chart === "spending_pace" ? spendingPaceChart(spending) : spendingByCategoryChart(spending));
    }
    case "income_vs_spending": {
      const key = reportsPeriodKey(queryOf({ period: args.period, from: args.from, to: args.to }));
      return built(incomeVsSpendingChart(serializeReports(await loadReportsOverview(user, key, null))));
    }
    case "net_worth": {
      if (!args.accountId) return built(netWorthChart(await loadAppNetWorth(user)));
      const page = await loadAppAccountPage(user, args.accountId, 3);
      return page ? built(accountBalanceChart(page)) : fail("No account with that id.");
    }
    case "trend": {
      if (!args.categoryId === !args.payee) return fail("Give either `categoryId` or `payee`.");
      if (args.categoryId) {
        const loaded = await loadCategoryTrend(user, args.categoryId);
        return loaded ? built(categoryTrendChart(serializeCategoryTrend(loaded))) : fail("No category with that id.");
      }
      const payee = args.payee!;
      const loaded =
        (await loadMerchantActivity(user, payee)) ?? (await loadMerchantActivity(user, merchantKeyFor({ title: payee, merchantName: null })));
      return loaded ? built(payeeTrendChart(serializeMerchant(loaded))) : fail("Nothing found from that payee.");
    }
  }
}
