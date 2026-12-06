import { selectActiveBudgetsByCategory } from "@/lib/active-budgets";
import { ymdFromDateUtc } from "@/lib/date-only";
import { scheduledOccurrencesInMonth, type RecurringForecastRule } from "@/lib/recurring-transactions";

/**
 * The Cumulative spending card's expected pace: what a month was expected to cost, and by when.
 *
 * Bills land on the day they are due. Rent on the 1st lifts the line on the 1st, rather than
 * reading as "over expected" until a straight line catches up with it weeks later. What is left of
 * each budget once its bills are taken out is spread evenly over the month, as before.
 *
 * What a bill adds follows Safe to spend (`src/lib/safe-to-spend.ts`): a bill in a category with a
 * monthly budget is part of that budget, so it only moves that much of it from the even spread to
 * its due day; a bill in a category without one is added on top, since the actual line counts it
 * and no budget does. A category whose bills come to more than its budget expects its bills.
 *
 * Yearly budgets are not monthly plans and stay out; a yearly bill with a recurring rule still
 * lands in its month, as a bill outside the monthly budgets.
 */

/** Where the expected line came from, so the card can say so. */
export type ExpectedSpendBasis = "budgets" | "average";

/** One bill due in a month: an occurrence of a recurring expense, or a planned expense. */
export type PaceBill = { dateYmd: string; cents: number; categoryId: string; name: string };

/** A bill as the chart's tooltip names it on its due day. */
export type ExpectedBill = { name: string; cents: number };

/** A recurring expense rule, as far as its schedule and amount go. */
export type PaceRule = Pick<
  RecurringForecastRule,
  "cadence" | "nextExpectedDate" | "anchorDay" | "secondAnchorDay" | "beforeWeekend" | "endDate"
> & { name: string; amountCents: number; categoryId: string; createdAt: Date };

/** A planned one-off expense. */
export type PacePlan = { date: Date; name: string; amountCents: number; categoryId: string };

/** The bills the line is drawn from: enabled recurring expenses and planned expenses, home currency only. */
export type PaceSources = { rules: readonly PaceRule[]; plans: readonly PacePlan[] };

export type MonthExpectation = {
  /** What the whole month was expected to come to. */
  totalCents: number;
  /** Running total expected by the end of each day of the month, the 1st first. */
  byDay: number[];
  /** The bills due on each day, the 1st first. */
  billsByDay: ExpectedBill[][];
};

/**
 * The bills due in `ym`. A rule counts every date its schedule puts in the month, paid or not, but
 * not in months before it was created: its schedule says nothing about a time it did not exist.
 */
export function billsInMonth(sources: PaceSources, ym: string): PaceBill[] {
  const bills: PaceBill[] = [];
  for (const rule of sources.rules) {
    if (ymdFromDateUtc(rule.createdAt).slice(0, 7) > ym) continue;
    for (const date of scheduledOccurrencesInMonth(rule, ym)) {
      bills.push({ dateYmd: ymdFromDateUtc(date), cents: rule.amountCents, categoryId: rule.categoryId, name: rule.name });
    }
  }
  for (const plan of sources.plans) {
    const dateYmd = ymdFromDateUtc(plan.date);
    if (dateYmd.slice(0, 7) !== ym) continue;
    bills.push({ dateYmd, cents: plan.amountCents, categoryId: plan.categoryId, name: plan.name });
  }
  return bills.sort((a, b) => a.dateYmd.localeCompare(b.dateYmd) || a.name.localeCompare(b.name));
}

function daysInMonth(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * One month's expected pace: its bills on their due days, and the rest spread evenly.
 *
 * With `averageCents` (no budgets to go by) the month is expected to cost that, or its bills if
 * they come to more; the bills land on their days and the rest of the average is spread evenly.
 * Otherwise each budget in `budgets` (category to limit) holds its own bills, and bills in
 * categories without a budget come on top.
 */
export function expectMonth(input: {
  ym: string;
  budgets: ReadonlyMap<string, number>;
  bills: readonly PaceBill[];
  averageCents?: number | null;
}): MonthExpectation {
  const days = daysInMonth(input.ym);
  const billsByDay: ExpectedBill[][] = Array.from({ length: days }, () => []);
  const billsByCategory = new Map<string, number>();
  let billsCents = 0;
  for (const bill of input.bills) {
    const day = Number(bill.dateYmd.slice(8, 10));
    if (bill.dateYmd.slice(0, 7) !== input.ym || day < 1 || day > days) continue;
    billsByDay[day - 1].push({ name: bill.name, cents: bill.cents });
    billsByCategory.set(bill.categoryId, (billsByCategory.get(bill.categoryId) ?? 0) + bill.cents);
    billsCents += bill.cents;
  }

  let spreadCents = 0;
  if (input.averageCents !== undefined && input.averageCents !== null) {
    spreadCents = Math.max(0, input.averageCents - billsCents);
  } else {
    for (const [categoryId, limitCents] of input.budgets) {
      spreadCents += Math.max(0, limitCents - (billsByCategory.get(categoryId) ?? 0));
    }
  }

  const byDay: number[] = [];
  let billsSoFar = 0;
  for (let index = 0; index < days; index += 1) {
    for (const bill of billsByDay[index]) billsSoFar += bill.cents;
    byDay.push(Math.round((spreadCents * (index + 1)) / days) + billsSoFar);
  }
  return { totalCents: spreadCents + billsCents, byDay, billsByDay };
}

/** Each category's monthly budget in force for `ym`, as the Budgets card's month view takes it. */
export function monthlyBudgetsFor(
  budgets: readonly { categoryId: string; periodMonth: string; limitCents: number }[],
  ym: string,
): Map<string, number> {
  return new Map(Array.from(selectActiveBudgetsByCategory(budgets, ym), ([categoryId, budget]) => [categoryId, budget.limitCents]));
}

/**
 * What one month of spending is expected to come to, before bills are placed in it.
 *
 * Budgets win when they exist — they are a deliberate statement of intent, where the
 * trailing average only restates habit. Months with no spend at all still count toward
 * that average: a quiet month is information, and dropping it would bias the baseline
 * upward. A user with neither budgets nor history gets no baseline rather than a zero
 * one, so the chart omits the comparison instead of implying a target of nothing.
 */
export function resolveMonthlyExpected(
  budgetedMonthlyCents: number,
  recentMonthlySpendCents: readonly number[],
): { cents: number; basis: ExpectedSpendBasis } | null {
  if (budgetedMonthlyCents > 0) return { cents: budgetedMonthlyCents, basis: "budgets" };
  if (recentMonthlySpendCents.length === 0) return null;
  const sum = recentMonthlySpendCents.reduce((total, cents) => total + cents, 0);
  if (sum <= 0) return null;
  return { cents: Math.round(sum / recentMonthlySpendCents.length), basis: "average" };
}

/** The expected line as the chart draws it: a month day by day, or month totals to add up. */
export type ExpectedPace = {
  basis: ExpectedSpendBasis;
  /** Month view: the month's expectation, from `expectMonth`. */
  month?: MonthExpectation;
  /** Months as buckets (year to date, a long range, all time): what a month was expected to come to. */
  monthTotalCents?: (ym: string) => number;
};

/**
 * The expected line for the dashboard's period, as the website's card and the phone's chart both
 * draw it. The basis is decided by the month shown (`ym`): its budgets if it has any, else the
 * average of `recentMonthlySpendCents`, else no line. A month shown day by day takes each budget
 * as the Budgets card judges it, rollover carry included. Shown by month, each month is expected
 * to cost what its own budgets and bills say, as the Budgets card adds up a range (no rollover).
 */
export function resolveExpectedPace(input: {
  /** A month shown day by day, or months as buckets. */
  byDay: boolean;
  ym: string;
  budgets: readonly { categoryId: string; periodMonth: string; limitCents: number }[];
  /** Rollover carried into `ym` by category (`carriesForMonth`); a month shown day by day only. */
  carries?: ReadonlyMap<string, number>;
  sources: PaceSources;
  /** Spend in each of the three months before `ym`, for a user without budgets. */
  recentMonthlySpendCents: readonly number[];
}): ExpectedPace | null {
  const budgetsNow = monthlyBudgetsFor(input.budgets, input.ym);
  // Budgets as set decide the basis; a carry only changes how much each one holds.
  const budgetedCents = Array.from(budgetsNow.values()).reduce((sum, cents) => sum + cents, 0);
  if (input.byDay && input.carries) {
    // A carry can be negative (overspent last month); a budget below nothing expects nothing.
    for (const [categoryId, limitCents] of budgetsNow) {
      budgetsNow.set(categoryId, Math.max(0, limitCents + (input.carries.get(categoryId) ?? 0)));
    }
  }
  const monthly = resolveMonthlyExpected(budgetedCents, input.recentMonthlySpendCents);
  if (!monthly) return null;
  const averageCents = monthly.basis === "average" ? monthly.cents : null;
  const forMonth = (ym: string) =>
    expectMonth({
      ym,
      budgets: averageCents !== null ? new Map() : ym === input.ym ? budgetsNow : monthlyBudgetsFor(input.budgets, ym),
      bills: billsInMonth(input.sources, ym),
      averageCents,
    });
  if (input.byDay) return { basis: monthly.basis, month: forMonth(input.ym) };
  return { basis: monthly.basis, monthTotalCents: (ym) => forMonth(ym).totalCents };
}

/** A bill as one category's pace takes it: its day of the month and amount. */
export type CategoryBill = { day: number; cents: number };

/** A month's bills by category, for the per-category pace (`projectMonthEndCents`). */
export function categoryBills(bills: readonly PaceBill[]): Map<string, CategoryBill[]> {
  const byCategory = new Map<string, CategoryBill[]>();
  for (const bill of bills) {
    const list = byCategory.get(bill.categoryId) ?? [];
    list.push({ day: Number(bill.dateYmd.slice(8, 10)), cents: bill.cents });
    byCategory.set(bill.categoryId, list);
  }
  return byCategory;
}

/**
 * Where one category's month ends at its rate so far, its bills counted as known: the month's
 * bills, plus what else was spent by `day` carried on at the same daily rate. Without bills it is
 * the plain straight line (spent ÷ days so far × days in the month). So rent paid on the 1st reads
 * as rent, not as rent every day of the month.
 *
 * What is spent beyond the bills due so far is the rest of the spending; a bill paid early is
 * counted in it until its day comes, which errs towards a warning rather than away from one.
 */
export function projectMonthEndCents(input: {
  spentCents: number;
  bills?: readonly CategoryBill[];
  day: number;
  daysInMonth: number;
}): number {
  const bills = input.bills ?? [];
  const billsCents = bills.reduce((sum, bill) => sum + bill.cents, 0);
  const dueCents = bills.filter((bill) => bill.day <= input.day).reduce((sum, bill) => sum + bill.cents, 0);
  const restCents = Math.max(0, input.spentCents - dueCents);
  return billsCents + Math.round((restCents / input.day) * input.daysInMonth);
}
