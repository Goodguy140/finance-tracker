import { describe, expect, it } from "vitest";
import type { AppSpending } from "@/lib/api-v1/spending";
import { budgetsChart, emptyChartReason, MAX_CHART_ROWS, netWorthChart, spendingByCategoryChart, spendingPaceChart } from "./charts";

/**
 * What `show_chart` hands the view. The loaders are the read tools' (tested with them); these
 * check what the chart adds on top: folding, ordering, naming the lines, and saying what it left out.
 */

function spending(overrides: Partial<AppSpending>): AppSpending {
  return {
    month: "2026-12",
    period: { range: "month", from: "2026-12-01", to: "2026-12-31", label: "December 2026" },
    today: "2026-12-11",
    currency: "CAD",
    compareWith: "none",
    showSavings: false,
    cumulative: { granularity: "day", days: [], totalCents: 0, expectedBasis: null, expectedGapCents: null, comparisonGapCents: null },
    categories: { totalCents: 0, grouped: false, slices: [], savings: null },
    ...overrides,
  } as AppSpending;
}

describe("spendingByCategoryChart", () => {
  it("keeps the biggest categories, folds the rest into one row that adds up, and keeps Savings out of the total", () => {
    const slices = Array.from({ length: 15 }, (_, i) => ({ name: `Category ${i + 1}`, cents: (15 - i) * 1000, color: "#000", kind: "category" as const }));
    const total = slices.reduce((sum, s) => sum + s.cents, 0);
    const chart = spendingByCategoryChart(
      spending({ categories: { totalCents: total, grouped: false, slices: [{ name: "Savings", cents: 5000, color: "#0a0", kind: "savings" }, ...slices], savings: { cents: 5000, accounts: 1 } } }),
    );
    if (chart.plot.form !== "bars") throw new Error("expected bars");
    const rows = chart.plot.rows;
    expect(rows).toHaveLength(MAX_CHART_ROWS);
    expect(rows.slice(0, 3).map((r) => r.label)).toEqual(["Category 1", "Category 2", "Category 3"]);
    expect(rows.at(-2)).toEqual({ label: "Other categories", cents: [5, 4, 3, 2, 1].reduce((sum, n) => sum + n * 1000, 0) });
    expect(rows.at(-1)).toEqual({ label: "Savings", cents: 5000 });
    // Every category is still counted once, in a row of its own or in Other.
    expect(rows.filter((r) => r.label !== "Savings").reduce((sum, r) => sum + r.cents, 0)).toBe(total);
    expect(chart.headline).toEqual({ label: "Spent", cents: total, detail: null });
    expect(chart.note).toContain("Savings");
  });
});

describe("spendingPaceChart", () => {
  const days = [1, 2, 3].map((day) => ({
    day,
    label: String(day),
    fullLabel: `Dec ${day}`,
    spentCents: 1000,
    totalCents: day < 3 ? day * 1000 : null,
    expectedCents: day * 1500,
    bills: [],
    comparisonCents: day * 900,
  }));

  it("draws the expected pace as a reference and the comparison only when one was asked for", () => {
    const plain = spendingPaceChart(spending({ cumulative: { granularity: "day", days, totalCents: 2000, expectedBasis: "budgets", expectedGapCents: -1000, comparisonGapCents: null } }));
    if (plain.plot.form !== "lines") throw new Error("expected lines");
    expect(plain.plot.series.map((s) => [s.name, s.style])).toEqual([
      ["Spent", undefined],
      ["Expected", "reference"],
    ]);
    expect(plain.plot.series[0].values).toEqual([1000, 2000, null]);
    expect(plain.headline).toEqual({ label: "Spent so far", cents: 2000, detail: "$10.00 under the expected pace" });

    const compared = spendingPaceChart(
      spending({ compareWith: "last-month", cumulative: { granularity: "day", days, totalCents: 2000, expectedBasis: "budgets", expectedGapCents: 500, comparisonGapCents: 200 } }),
    );
    if (compared.plot.form !== "lines") throw new Error("expected lines");
    expect(compared.plot.series.map((s) => s.name)).toEqual(["Spent", "Expected", "Last month"]);
    expect(compared.headline?.detail).toBe("$5.00 over the expected pace");
  });
});

describe("budgetsChart", () => {
  it("shows the fullest budgets first and says how many it left out", () => {
    const budgets = Array.from({ length: 14 }, (_, i) => ({
      categoryId: `c${i}`,
      categoryName: `Budget ${i}`,
      limitCents: 10_000,
      monthlyLimitCents: 10_000,
      rolloverCents: 0,
      spentCents: i * 1000,
      percentUsed: i * 10,
      groupName: null,
      rollover: false,
    }));
    const chart = budgetsChart({
      periodMonth: "2026-12",
      period: { range: "month", from: "2026-12-01", to: "2026-12-31", label: "December 2026" },
      currentMonth: "2026-12",
      trends: true,
      currency: "CAD",
      budgets,
      totalLimitCents: 140_000,
      totalSpentCents: 91_000,
      yearly: [],
    } as unknown as Parameters<typeof budgetsChart>[0]);
    if (chart.plot.form !== "budgets") throw new Error("expected budgets");
    expect(chart.plot.rows).toHaveLength(MAX_CHART_ROWS);
    expect(chart.plot.rows[0]).toEqual({ label: "Budget 13", spentCents: 13_000, limitCents: 10_000 });
    expect(chart.plot.rows.at(-1)?.label).toBe("Budget 2");
    expect(chart.note).toBe("The 12 fullest of 14 budgets.");
    expect(chart.headline).toEqual({ label: "Spent", cents: 91_000, detail: "of $1,400.00 budgeted" });
  });
});

describe("emptyChartReason", () => {
  it("refuses a chart with nothing on it, and says why", () => {
    const empty = netWorthChart({ currency: "CAD", assetsCents: 0, liabilitiesCents: 0, netCents: 0, points: [], accounts: [] });
    expect(emptyChartReason(empty)).toBe("Nothing to chart: no balances are recorded yet.");
    const drawn = netWorthChart({ currency: "CAD", assetsCents: 100, liabilitiesCents: 0, netCents: 100, points: [{ ym: "2026-12", label: "Dec", netCents: 100 }], accounts: [] });
    expect(emptyChartReason(drawn)).toBeNull();
  });
});
