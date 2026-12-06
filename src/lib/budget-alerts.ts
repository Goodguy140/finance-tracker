import { endExclusiveOfMonthYm, startOfMonthYm } from "@/lib/dashboard-period";
import { projectMonthEndCents, type CategoryBill } from "@/lib/expected-pace";
import { formatCurrency } from "@/lib/money";

export type BudgetProgressInput = {
  categoryId: string;
  categoryName: string;
  spentCents: number;
  limitCents: number;
};

export type BudgetWarningSeverity = "warning" | "critical";

export type BudgetWarning = {
  categoryId: string;
  categoryName: string;
  spentCents: number;
  limitCents: number;
  percentUsed: number;
  /** limit − spent: positive when under budget, negative when over. */
  remainingCents: number;
  daysLeft: number;
  severity: BudgetWarningSeverity;
  message: string;
};

export type BudgetTrendAlert = {
  categoryId: string;
  categoryName: string;
  paceRatio: number;
  projectedOverCents: number;
  message: string;
};

export type PriorMonthSpendInput = {
  categoryId: string;
  spentCents: number;
  limitCents: number;
};

/** Inclusive day count in a calendar month (`YYYY-MM`). */
export function daysInMonthYm(ym: string): number {
  const start = startOfMonthYm(ym);
  const end = endExclusiveOfMonthYm(ym);
  return Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
}

/** 1-based day index within `ym` for `reference` (clamped to month bounds). */
export function dayOfMonthInYm(reference: Date, ym: string): number {
  const start = startOfMonthYm(ym);
  const end = endExclusiveOfMonthYm(ym);
  const refMs = reference.getTime();
  if (refMs < start.getTime()) return 1;
  if (refMs >= end.getTime()) return daysInMonthYm(ym);
  const dayMs = 24 * 60 * 60 * 1000;
  return Math.floor((refMs - start.getTime()) / dayMs) + 1;
}

/** Whole days remaining in `ym` after `reference` (0 on last day of month). */
export function daysLeftInMonthYm(reference: Date, ym: string): number {
  const total = daysInMonthYm(ym);
  const elapsed = dayOfMonthInYm(reference, ym);
  return Math.max(0, total - elapsed);
}

export function percentUsed(spentCents: number, limitCents: number): number {
  if (limitCents <= 0) return 0;
  return Math.round((spentCents / limitCents) * 100);
}

export function formatBudgetWarningMessage(
  categoryName: string,
  pct: number,
  daysLeft: number,
  remainingCents?: number,
  currency = "CAD",
): string {
  const dayLabel = daysLeft === 1 ? "day" : "days";
  if (remainingCents === undefined) {
    return `${categoryName} is ${pct}% used with ${daysLeft} ${dayLabel} left.`;
  }
  return `${categoryName} is ${pct}% used — ${formatCurrency(remainingCents, currency)} left, ${daysLeft} ${dayLabel} left.`;
}

export function formatBudgetOverBudgetMessage(categoryName: string, overCents: number, currency = "CAD"): string {
  return `${categoryName} is over budget by ${formatCurrency(overCents, currency)}.`;
}

const SEVERITY_RANK: Record<BudgetWarningSeverity, number> = { critical: 1, warning: 0 };

export function computeBudgetWarnings(
  rows: BudgetProgressInput[],
  options: {
    ym: string;
    reference?: Date;
    warningThresholdPct?: number;
    /** The home currency the amounts are in; budgets are never in any other. */
    currency?: string;
  },
): BudgetWarning[] {
  const reference = options.reference ?? new Date();
  const currency = options.currency ?? "CAD";
  const warningThreshold = options.warningThresholdPct ?? 80;
  const daysLeft = daysLeftInMonthYm(reference, options.ym);

  return rows
    .filter((row) => row.limitCents > 0)
    .map((row) => {
      const pct = percentUsed(row.spentCents, row.limitCents);
      // Classify on cents, not the rounded percent: being exactly at the limit
      // (e.g. right after a rebalance) is on-budget, not over.
      const severity: BudgetWarningSeverity | null =
        row.spentCents > row.limitCents
          ? "critical"
          : row.spentCents < row.limitCents && pct >= warningThreshold
            ? "warning"
            : null;
      if (!severity) return null;
      const remainingCents = row.limitCents - row.spentCents;
      return {
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        spentCents: row.spentCents,
        limitCents: row.limitCents,
        percentUsed: pct,
        remainingCents,
        daysLeft,
        severity,
        message:
          severity === "critical"
            ? formatBudgetOverBudgetMessage(row.categoryName, -remainingCents, currency)
            : formatBudgetWarningMessage(row.categoryName, pct, daysLeft, remainingCents, currency),
      };
    })
    .filter((row): row is BudgetWarning => row !== null)
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.percentUsed - a.percentUsed);
}

/**
 * Categories heading over budget at their rate so far (`projectMonthEndCents`). `paceRatio` is
 * where the month ends at that rate as a share of the limit; above 1 means over.
 *
 * A category's bills this month (`billsByCategory`) count as known: rent paid on the 1st is the
 * month's rent, not a daily rate. Without them the rate is the plain straight line.
 */
export function computeOverBudgetTrends(
  rows: BudgetProgressInput[],
  options: {
    ym: string;
    reference?: Date;
    paceThreshold?: number;
    minElapsedDays?: number;
    currency?: string;
    /** This month's bills by category, each with its day of the month. */
    billsByCategory?: ReadonlyMap<string, readonly CategoryBill[]>;
  },
): BudgetTrendAlert[] {
  const reference = options.reference ?? new Date();
  const currency = options.currency ?? "CAD";
  const paceThreshold = options.paceThreshold ?? 1.05;
  const minElapsedDays = options.minElapsedDays ?? 3;
  const totalDays = daysInMonthYm(options.ym);
  const elapsed = dayOfMonthInYm(reference, options.ym);
  // Too early in the month for a projection to mean anything (one purchase on
  // day 1 would look like a runaway pace).
  if (elapsed < minElapsedDays || totalDays <= 0) return [];

  return rows
    // Skip categories already over budget: the critical warning is the headline,
    // and "on track to exceed" is contradictory once it has already exceeded.
    .filter((row) => row.limitCents > 0 && row.spentCents > 0 && row.spentCents < row.limitCents)
    .map((row) => {
      const projectedSpendCents = projectMonthEndCents({
        spentCents: row.spentCents,
        bills: options.billsByCategory?.get(row.categoryId),
        day: elapsed,
        daysInMonth: totalDays,
      });
      const paceRatio = projectedSpendCents / row.limitCents;
      if (paceRatio < paceThreshold) return null;

      const projectedOverCents = Math.max(0, projectedSpendCents - row.limitCents);
      const pctOverPace = Math.round((paceRatio - 1) * 100);

      return {
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        paceRatio,
        projectedOverCents,
        message:
          projectedOverCents > 0
            ? `${row.categoryName} is on track to exceed its budget by ${formatCurrency(projectedOverCents, currency)} (${pctOverPace}% ahead of pace).`
            : `${row.categoryName} is spending ${pctOverPace}% faster than the month-to-date pace.`,
      };
    })
    .filter((row): row is BudgetTrendAlert => row !== null)
    .sort((a, b) => b.paceRatio - a.paceRatio);
}

/**
 * Month-over-month: spending so far against last month by the same day of the month, as the
 * Cumulative spending card's "Compare with" lines them up. `priorByCategory` holds last month's
 * spending through that day (`priorMonthThroughDay` says which). Bills fall on much the same days
 * each month, so they cancel out; comparing daily averages made one early in the month look like
 * a spike.
 */
export function computeMonthOverMonthTrends(
  rows: BudgetProgressInput[],
  priorByCategory: Map<string, PriorMonthSpendInput>,
  options: {
    ym: string;
    reference?: Date;
    rateThreshold?: number;
    minElapsedDays?: number;
    currency?: string;
  },
): BudgetTrendAlert[] {
  const reference = options.reference ?? new Date();
  const currency = options.currency ?? "CAD";
  const rateThreshold = options.rateThreshold ?? 1.1;
  const minElapsedDays = options.minElapsedDays ?? 3;
  const elapsed = dayOfMonthInYm(reference, options.ym);
  // Too little of either month to compare in the first days.
  if (elapsed < minElapsedDays) return [];

  return rows
    // Already-over-budget categories are covered by the critical warning.
    .filter((row) => row.limitCents > 0 && row.spentCents > 0 && row.spentCents < row.limitCents)
    .map((row) => {
      const prior = priorByCategory.get(row.categoryId);
      if (!prior || prior.spentCents <= 0) return null;

      const rateRatio = row.spentCents / prior.spentCents;
      if (rateRatio < rateThreshold) return null;

      const pctMore = Math.round((rateRatio - 1) * 100);
      return {
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        paceRatio: rateRatio,
        projectedOverCents: 0,
        message: `${row.categoryName} is at ${formatCurrency(row.spentCents, currency)} so far, ${pctMore}% more than by this day last month (${formatCurrency(prior.spentCents, currency)}).`,
      };
    })
    .filter((row): row is BudgetTrendAlert => row !== null)
    .sort((a, b) => b.paceRatio - a.paceRatio);
}

/**
 * The last day of last month to count against this month's first `day` days: the same day, or
 * all of last month on this month's last day, so month end compares with month end.
 */
export function priorMonthThroughDay(day: number, ym: string): number {
  return day >= daysInMonthYm(ym) ? 31 : day;
}
