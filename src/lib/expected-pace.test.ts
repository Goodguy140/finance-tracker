import { describe, expect, it } from "vitest";
import { dateFromYmd } from "./date-only";
import { billsInMonth, expectMonth, resolveExpectedPace, type PaceBill, type PaceRule } from "./expected-pace";

const bill = (dateYmd: string, cents: number, categoryId: string, name = categoryId): PaceBill => ({ dateYmd, cents, categoryId, name });

describe("expectMonth", () => {
  // April 2026 has 30 days.
  const budgets = new Map([
    ["housing", 160_000],
    ["groceries", 60_000],
  ]);

  it("lifts the line on a bill's due day and spreads the rest of the budgets evenly", () => {
    const month = expectMonth({ ym: "2026-04", budgets, bills: [bill("2026-04-01", 160_000, "housing", "Rent")] });
    // Rent is all of Housing, so only Groceries is spread: 2,000 a day.
    expect(month.byDay[0]).toBe(162_000);
    expect(month.byDay[9]).toBe(180_000);
    expect(month.byDay[29]).toBe(220_000);
    expect(month.totalCents).toBe(220_000);
    expect(month.billsByDay[0]).toEqual([{ name: "Rent", cents: 160_000 }]);
    expect(month.billsByDay[1]).toEqual([]);
  });

  it("adds a bill outside every budget on top, and expects a bill that outgrows its budget", () => {
    const month = expectMonth({
      ym: "2026-04",
      budgets,
      bills: [bill("2026-04-01", 170_000, "housing", "Rent"), bill("2026-04-18", 2_000, "streaming", "Streaming")],
    });
    expect(month.totalCents).toBe(170_000 + 60_000 + 2_000);
    // The 18th steps up by the streaming bill and a day of groceries.
    expect(month.byDay[17] - month.byDay[16]).toBe(2_000 + 2_000);
  });

  it("without budgets, places the bills and spreads the rest of the average", () => {
    const month = expectMonth({ ym: "2026-04", budgets: new Map(), bills: [bill("2026-04-01", 60_000, "housing")], averageCents: 90_000 });
    expect(month.byDay[0]).toBe(61_000);
    expect(month.totalCents).toBe(90_000);
  });
});

describe("billsInMonth", () => {
  const rent: PaceRule = {
    name: "Rent",
    amountCents: 160_000,
    categoryId: "housing",
    cadence: "MONTHLY",
    // November's is paid; the rule waits on December.
    nextExpectedDate: dateFromYmd("2026-12-01"),
    anchorDay: 1,
    secondAnchorDay: null,
    beforeWeekend: false,
    endDate: null,
    createdAt: new Date("2026-10-20T12:00:00Z"),
  };
  const plan = { date: dateFromYmd("2026-11-20"), name: "Car repair", amountCents: 80_000, categoryId: "car" };

  it("counts a posted occurrence and the month's plans, but not months before the rule existed", () => {
    expect(billsInMonth({ rules: [rent], plans: [plan] }, "2026-11")).toEqual([
      bill("2026-11-01", 160_000, "housing", "Rent"),
      bill("2026-11-20", 80_000, "car", "Car repair"),
    ]);
    expect(billsInMonth({ rules: [rent], plans: [plan] }, "2026-09")).toEqual([]);
  });
});

describe("resolveExpectedPace", () => {
  const sources = {
    rules: [],
    plans: [{ date: dateFromYmd("2026-02-10"), name: "Insurance", amountCents: 50_000, categoryId: "insurance" }],
  };

  it("by month, takes each month's own budgets and bills, as the Budgets card adds up a range", () => {
    const pace = resolveExpectedPace({
      byDay: false,
      ym: "2026-03",
      budgets: [
        { categoryId: "groceries", periodMonth: "2026-02", limitCents: 60_000 },
        { categoryId: "groceries", periodMonth: "2026-03", limitCents: 70_000 },
      ],
      sources,
      recentMonthlySpendCents: [],
    });
    expect(pace?.basis).toBe("budgets");
    // No budget in January yet; February's budget plus the insurance; March's own budget.
    expect(["2026-01", "2026-02", "2026-03"].map((ym) => pace?.monthTotalCents?.(ym))).toEqual([0, 110_000, 70_000]);
  });

  it("takes a month's budgets with their rollover carry, as the Budgets card does", () => {
    const budgets = [
      { categoryId: "groceries", periodMonth: "2026-01", limitCents: 60_000 },
      { categoryId: "dining", periodMonth: "2026-01", limitCents: 20_000 },
    ];
    const carries = new Map([
      ["groceries", 6_000],
      ["dining", -30_000],
    ]);
    const pace = resolveExpectedPace({ byDay: true, ym: "2026-02", budgets, carries, sources, recentMonthlySpendCents: [] });
    // Groceries 66,000, Dining overspent past nothing, and the insurance bill outside both.
    expect(pace?.month?.totalCents).toBe(66_000 + 0 + 50_000);
    expect(pace?.basis).toBe("budgets");
  });

  it("draws no line from bills alone, with neither budgets nor past spending", () => {
    expect(resolveExpectedPace({ byDay: true, ym: "2026-02", budgets: [], sources, recentMonthlySpendCents: [0, 0, 0] })).toBeNull();
  });
});
