import type { ParsedDashboardPeriod } from "@/lib/dashboard-period";
import { monthsOfPeriod } from "@/lib/dashboard-period";
import { serializeAppPeriod } from "@/lib/api-v1/period";
import { buildMonthlyBudgetProgress, buildRangeBudgetProgress, budgetRowPercentUsed } from "@/lib/budget-progress";
import { currentYmInTimeZone } from "@/lib/period-month";
import { prisma } from "@/lib/prisma";
import { loadYearlyBudgetRows } from "@/lib/yearly-budgets";

type BudgetsUser = { id: string; timezone: string | null };

/**
 * `GET /api/v1/budgets` and the AI connector's `get_budgets`: each budget against its spending
 * for a month, year to date or a custom range, as the dashboard's Budgets card adds them up,
 * with yearly budgets as sinking funds beside them.
 */
export async function loadAppBudgets(user: BudgetsUser, period: ParsedDashboardPeriod) {
  const ym = period.ym;
  const isMonth = period.range === "month";

  const progress = isMonth
    ? await buildMonthlyBudgetProgress(user.id, ym)
    : await buildRangeBudgetProgress(user.id, period.transactionDateFilter.date!, monthsOfPeriod(period));
  // Added for the phone app's Budgets screen; scripts written against the first fields are unaffected.
  const [yearly, categories] = await Promise.all([
    loadYearlyBudgetRows(user.id, ym, progress.currency),
    prisma.category.findMany({
      where: { userId: user.id, kind: "EXPENSE" },
      select: { id: true, groupName: true, rolloverSinceMonth: true },
    }),
  ]);
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const groupOf = (categoryId: string) => categoryById.get(categoryId)?.groupName ?? null;

  return {
    periodMonth: progress.periodMonth,
    // The month, year to date or custom range shown; added with ranges, so a month is the default.
    period: serializeAppPeriod(period),
    // The month budgets are changed from (the user's own this month); the phone edits only there.
    currentMonth: currentYmInTimeZone(user.timezone),
    // Each budget's category has a page at /api/v1/categories/:id/trend.
    trends: true,
    currency: progress.currency,
    budgets: progress.budgets.map((row) => ({
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      // The month's limit with any budget rollover included, then its two parts.
      limitCents: row.limitCents,
      monthlyLimitCents: row.baseLimitCents,
      rolloverCents: row.carryCents,
      spentCents: row.spentCents,
      percentUsed: budgetRowPercentUsed(row),
      groupName: groupOf(row.categoryId),
      // Rollover is on for the category from this month or earlier; a range has none to show.
      rollover: isMonth && (categoryById.get(row.categoryId)?.rolloverSinceMonth ?? "9999-12") <= ym,
    })),
    totalLimitCents: progress.totalLimitCents,
    totalSpentCents: progress.totalSpentCents,
    // Yearly budgets as sinking funds, kept out of the monthly totals as on the website.
    yearly: yearly.map((row) => ({ ...row, groupName: groupOf(row.categoryId) })),
  };
}
