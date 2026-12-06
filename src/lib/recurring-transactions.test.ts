import { describe, expect, it } from "vitest";
import { dateFromYmd, ymdFromDateUtc } from "./date-only";
import {
  advanceRecurringDate,
  advanceRecurringDateOnOrAfter,
  bucketIncomeCentsByYm,
  computeRecurringCashFlowSummary,
  computeThreeMonthAverageIncomeCents,
  DEFAULT_SEMI_MONTHLY_DAYS,
  firstSemiMonthlyDateOnOrAfter,
  getPastMonthYmsBefore,
  getRecurringDateStatus,
  isRecurringOccurrenceOnOrAfterNext,
  recurringAnchor,
  recurringOccurrenceInMonth,
  scheduledOccurrencesInMonth,
} from "./recurring-transactions";

describe("advanceRecurringDate", () => {
  it("advances weekly and biweekly cadences by calendar days", () => {
    const start = dateFromYmd("2026-05-01");

    expect(ymdFromDateUtc(advanceRecurringDate(start, "WEEKLY"))).toBe("2026-05-08");
    expect(ymdFromDateUtc(advanceRecurringDate(start, "BIWEEKLY"))).toBe("2026-05-15");
  });

  it("clamps month-end dates across short months", () => {
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2026-01-31"), "MONTHLY"))).toBe("2026-02-28");
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2026-10-31"), "QUARTERLY"))).toBe("2027-01-31");
  });

  it("handles leap years for yearly and biennial cadences", () => {
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2024-02-29"), "YEARLY"))).toBe("2025-02-28");
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2024-02-29"), "BIENNIAL"))).toBe("2026-02-28");
  });

  it("returns to the anchor day after a month that clamped it", () => {
    const feb = dateFromYmd("2026-02-28");
    expect(ymdFromDateUtc(advanceRecurringDate(feb, "MONTHLY", 31))).toBe("2026-03-31");
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2026-03-31"), "MONTHLY", 31))).toBe("2026-04-30");
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2025-11-30"), "QUARTERLY", 31))).toBe("2026-02-28");
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2025-02-28"), "YEARLY", 29))).toBe("2026-02-28");
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2027-02-28"), "YEARLY", 29))).toBe("2028-02-29");
  });

  it("advances overdue occurrences one cadence at a time", () => {
    const overdue = dateFromYmd("2026-01-15");

    expect(ymdFromDateUtc(advanceRecurringDate(overdue, "MONTHLY"))).toBe("2026-02-15");
  });
});

describe("advanceRecurringDateOnOrAfter", () => {
  it("leaves future and current expected dates unchanged", () => {
    const today = dateFromYmd("2026-05-10");
    const current = dateFromYmd("2026-05-10");
    const future = dateFromYmd("2026-05-17");

    expect(advanceRecurringDateOnOrAfter(current, "WEEKLY", today).getTime()).toBe(current.getTime());
    expect(advanceRecurringDateOnOrAfter(future, "WEEKLY", today).getTime()).toBe(future.getTime());
  });

  it("does not drift when rolling a month-end date through February", () => {
    const rolled = advanceRecurringDateOnOrAfter(dateFromYmd("2026-01-31"), "MONTHLY", dateFromYmd("2026-03-01"));
    expect(ymdFromDateUtc(rolled)).toBe("2026-03-31");
    // A rule already waiting on Feb 28 lands back on its anchor.
    const fromClamped = advanceRecurringDateOnOrAfter(dateFromYmd("2026-02-28"), "MONTHLY", dateFromYmd("2026-03-01"), 31);
    expect(ymdFromDateUtc(fromClamped)).toBe("2026-03-31");
  });

  it("rolls dates forward only when a forecast needs the first occurrence in a period", () => {
    const rolled = advanceRecurringDateOnOrAfter(
      dateFromYmd("2026-04-01"),
      "BIWEEKLY",
      dateFromYmd("2026-05-01"),
    );

    expect(ymdFromDateUtc(rolled)).toBe("2026-05-13");
  });
});

describe("getRecurringDateStatus", () => {
  it("classifies overdue, due, and upcoming by UTC calendar day", () => {
    const today = dateFromYmd("2026-05-10");

    expect(getRecurringDateStatus(dateFromYmd("2026-05-09"), today)).toBe("overdue");
    expect(getRecurringDateStatus(dateFromYmd("2026-05-10"), today)).toBe("due");
    expect(getRecurringDateStatus(dateFromYmd("2026-05-11"), today)).toBe("upcoming");
  });
});

describe("getPastMonthYmsBefore", () => {
  it("returns the three calendar months before the anchor month", () => {
    expect(getPastMonthYmsBefore("2026-06", 3)).toEqual(["2026-03", "2026-04", "2026-05"]);
  });
});

describe("computeThreeMonthAverageIncomeCents", () => {
  it("averages monthly income totals across the requested months", () => {
    const incomeByYm = bucketIncomeCentsByYm([
      { amountCents: 100_000, date: dateFromYmd("2026-03-01") },
      { amountCents: 50_000, date: dateFromYmd("2026-03-15") },
      { amountCents: 300_000, date: dateFromYmd("2026-04-10") },
      { amountCents: 0, date: dateFromYmd("2026-06-01") },
    ]);

    expect(
      computeThreeMonthAverageIncomeCents(["2026-03", "2026-04", "2026-05"], incomeByYm),
    ).toBe(150_000);
  });
});

describe("computeRecurringCashFlowSummary", () => {
  it("uses expected income override when provided", () => {
    const summary = computeRecurringCashFlowSummary(
      [
        {
          type: "INCOME",
          amountCents: 999_999,
          cadence: "MONTHLY",
          nextExpectedDate: dateFromYmd("2026-05-01"),
          endDate: null,
          enabled: true,
        },
        {
          type: "EXPENSE",
          amountCents: 2_000,
          cadence: "MONTHLY",
          nextExpectedDate: dateFromYmd("2026-05-01"),
          endDate: null,
          enabled: true,
        },
      ],
      {
        start: dateFromYmd("2026-05-01"),
        endExclusive: dateFromYmd("2026-06-01"),
      },
      { expectedIncomeCents: 120_000 },
    );

    expect(summary).toEqual({
      incomeCents: 120_000,
      expenseCents: 2_000,
      netCents: 118_000,
    });
  });

  it("counts a recurring transfer as neither income nor a bill", () => {
    const monthly = { cadence: "MONTHLY" as const, nextExpectedDate: dateFromYmd("2026-05-01"), endDate: null, enabled: true };
    const summary = computeRecurringCashFlowSummary(
      [
        { ...monthly, type: "EXPENSE", amountCents: 2_000 },
        { ...monthly, type: "TRANSFER", amountCents: 50_000 },
      ],
      { start: dateFromYmd("2026-05-01"), endExclusive: dateFromYmd("2026-06-01") },
    );
    expect(summary).toEqual({ incomeCents: 0, expenseCents: 2_000, netCents: -2_000 });
  });

  it("sums enabled recurring income and expenses inside the dashboard period", () => {
    const summary = computeRecurringCashFlowSummary(
      [
        {
          type: "INCOME",
          amountCents: 250_000,
          cadence: "BIWEEKLY",
          nextExpectedDate: dateFromYmd("2026-05-01"),
          endDate: null,
          enabled: true,
        },
        {
          type: "EXPENSE",
          amountCents: 1_500,
          cadence: "WEEKLY",
          nextExpectedDate: dateFromYmd("2026-05-06"),
          endDate: null,
          enabled: true,
        },
        {
          type: "EXPENSE",
          amountCents: 9_999,
          cadence: "MONTHLY",
          nextExpectedDate: dateFromYmd("2026-05-10"),
          endDate: null,
          enabled: false,
        },
      ],
      {
        start: dateFromYmd("2026-05-01"),
        endExclusive: dateFromYmd("2026-06-01"),
      },
    );

    expect(summary).toEqual({
      incomeCents: 750_000,
      expenseCents: 6_000,
      netCents: 744_000,
    });
  });

  it("honors rule end dates", () => {
    const summary = computeRecurringCashFlowSummary(
      [
        {
          type: "EXPENSE",
          amountCents: 1_000,
          cadence: "WEEKLY",
          nextExpectedDate: dateFromYmd("2026-05-01"),
          endDate: dateFromYmd("2026-05-08"),
          enabled: true,
        },
      ],
      {
        start: dateFromYmd("2026-05-01"),
        endExclusive: dateFromYmd("2026-06-01"),
      },
    );

    expect(summary.expenseCents).toBe(2_000);
  });
});

describe("recurringOccurrenceInMonth", () => {
  const rule = (nextYmd: string, cadence: "WEEKLY" | "MONTHLY" | "YEARLY" = "MONTHLY", endYmd?: string) => ({
    cadence,
    nextExpectedDate: dateFromYmd(nextYmd),
    endDate: endYmd ? dateFromYmd(endYmd) : null,
  });
  const occurrence = (r: ReturnType<typeof rule>, ym: string, currentYm = "2026-10") => {
    const date = recurringOccurrenceInMonth(r, ym, currentYm);
    return date ? ymdFromDateUtc(date) : null;
  };

  it("shows a rule in the month of its next expected date", () => {
    expect(occurrence(rule("2026-10-15"), "2026-10")).toBe("2026-10-15");
    expect(occurrence(rule("2026-10-15"), "2026-09")).toBeNull();
  });

  it("carries a rule overdue from an earlier month into the current month at this month's date", () => {
    expect(occurrence(rule("2026-08-20"), "2026-10")).toBe("2026-10-20");
    expect(occurrence(rule("2026-08-20", "WEEKLY"), "2026-10")).toBe("2026-10-01");
    expect(occurrence(rule("2026-08-20"), "2026-11")).toBe("2026-11-20");
  });

  it("keeps the overdue occurrence in its own month and out of the months in between", () => {
    expect(occurrence(rule("2026-08-20"), "2026-08")).toBe("2026-08-20");
    expect(occurrence(rule("2026-08-20"), "2026-09")).toBeNull();
  });

  it("projects a month-end rule waiting on Feb 28 back to the 31st", () => {
    const waiting = { cadence: "MONTHLY" as const, nextExpectedDate: dateFromYmd("2027-02-28"), anchorDay: 31, endDate: null };
    expect(ymdFromDateUtc(recurringOccurrenceInMonth(waiting, "2027-03", "2026-10")!)).toBe("2027-03-31");
  });

  it("projects occurrences into future months", () => {
    expect(occurrence(rule("2026-10-15"), "2026-12")).toBe("2026-12-15");
    expect(occurrence(rule("2026-10-15", "YEARLY"), "2026-12")).toBeNull();
    expect(occurrence(rule("2026-10-15", "YEARLY"), "2027-10")).toBe("2027-10-15");
  });

  it("stops projecting after the rule's end date", () => {
    expect(occurrence(rule("2026-10-15", "MONTHLY", "2026-11-30"), "2026-11")).toBe("2026-11-15");
    expect(occurrence(rule("2026-10-15", "MONTHLY", "2026-11-30"), "2026-12")).toBeNull();
  });
});

describe("isRecurringOccurrenceOnOrAfterNext", () => {
  it("accepts the outstanding date and later dates on the cadence, nothing else", () => {
    const next = dateFromYmd("2026-08-20");
    expect(isRecurringOccurrenceOnOrAfterNext(next, "MONTHLY", dateFromYmd("2026-08-20"))).toBe(true);
    expect(isRecurringOccurrenceOnOrAfterNext(next, "MONTHLY", dateFromYmd("2026-10-20"))).toBe(true);
    expect(isRecurringOccurrenceOnOrAfterNext(next, "MONTHLY", dateFromYmd("2026-10-21"))).toBe(false);
    expect(isRecurringOccurrenceOnOrAfterNext(next, "MONTHLY", dateFromYmd("2026-07-20"))).toBe(false);
  });
});

describe("twice-a-month rules", () => {
  const walk = (startYmd: string, days: Parameters<typeof advanceRecurringDate>[2], count: number) => {
    const out = [startYmd];
    let date = dateFromYmd(startYmd);
    for (let i = 1; i < count; i++) {
      date = advanceRecurringDate(date, "SEMI_MONTHLY", days);
      out.push(ymdFromDateUtc(date));
    }
    return out;
  };

  it("lands on the 15th and the last day of each month, February included", () => {
    expect(walk("2027-01-15", DEFAULT_SEMI_MONTHLY_DAYS, 5)).toEqual([
      "2027-01-15",
      "2027-01-31",
      "2027-02-15",
      "2027-02-28",
      "2027-03-15",
    ]);
  });

  it("moves a weekend date to the Friday before and carries on from the usual days", () => {
    const days = { ...DEFAULT_SEMI_MONTHLY_DAYS, beforeWeekend: true };
    // Oct 31 2026 is a Saturday and Nov 15 a Sunday; Nov 30 is a Monday.
    expect(walk("2026-10-15", days, 4)).toEqual(["2026-10-15", "2026-10-30", "2026-11-13", "2026-11-30"]);
  });

  it("moves a Saturday 1st back into the month before without skipping it", () => {
    // Aug 1 2026 is a Saturday.
    expect(walk("2026-07-15", { day: 1, secondDay: 15, beforeWeekend: true }, 3)).toEqual([
      "2026-07-15",
      "2026-07-31",
      "2026-08-14",
    ]);
  });

  it("starts on the first of its days on or after the date entered", () => {
    expect(ymdFromDateUtc(firstSemiMonthlyDateOnOrAfter(dateFromYmd("2026-10-03"), DEFAULT_SEMI_MONTHLY_DAYS))).toBe(
      "2026-10-15",
    );
    expect(ymdFromDateUtc(firstSemiMonthlyDateOnOrAfter(dateFromYmd("2026-10-15"), DEFAULT_SEMI_MONTHLY_DAYS))).toBe(
      "2026-10-15",
    );
  });

  it("counts both paydays in a month's cash flow", () => {
    const rule = {
      type: "INCOME" as const,
      amountCents: 200_000,
      cadence: "SEMI_MONTHLY" as const,
      nextExpectedDate: dateFromYmd("2026-11-15"),
      anchorDay: 15,
      secondAnchorDay: 31,
      endDate: null,
      enabled: true,
    };
    const summary = computeRecurringCashFlowSummary([rule], {
      start: dateFromYmd("2026-11-01"),
      endExclusive: dateFromYmd("2026-12-01"),
    });
    expect(summary.incomeCents).toBe(400_000);
    expect(recurringAnchor(rule)).toEqual({ day: 15, secondDay: 31, beforeWeekend: false });
  });
});

describe("scheduledOccurrencesInMonth", () => {
  const rule = (
    cadence: Parameters<typeof advanceRecurringDate>[1],
    nextYmd: string,
    extra: { anchorDay?: number; secondAnchorDay?: number; beforeWeekend?: boolean; endYmd?: string } = {},
  ) => ({
    cadence,
    nextExpectedDate: dateFromYmd(nextYmd),
    anchorDay: extra.anchorDay ?? null,
    secondAnchorDay: extra.secondAnchorDay ?? null,
    beforeWeekend: extra.beforeWeekend ?? false,
    endDate: extra.endYmd ? dateFromYmd(extra.endYmd) : null,
  });
  const dates = (r: ReturnType<typeof rule>, ym: string) => scheduledOccurrencesInMonth(r, ym).map(ymdFromDateUtc);

  it("keeps a month's occurrence on its day after it is posted and the rule has moved on", () => {
    // November's rent is paid, so the rule waits on December 1st.
    expect(dates(rule("MONTHLY", "2026-12-01", { anchorDay: 1 }), "2026-11")).toEqual(["2026-11-01"]);
    // A rule on the 31st lands on the last day of a shorter month.
    expect(dates(rule("MONTHLY", "2026-03-31", { anchorDay: 31 }), "2026-02")).toEqual(["2026-02-28"]);
  });

  it("puts quarterly and yearly rules only in their own months", () => {
    const quarterly = rule("QUARTERLY", "2027-01-15", { anchorDay: 15 });
    expect(dates(quarterly, "2026-10")).toEqual(["2026-10-15"]);
    expect(dates(quarterly, "2026-11")).toEqual([]);
    expect(dates(rule("YEARLY", "2027-03-10", { anchorDay: 10 }), "2026-03")).toEqual(["2026-03-10"]);
  });

  it("steps a weekly or biweekly rule back to the dates walking forward would reach", () => {
    const biweekly = rule("BIWEEKLY", "2026-12-04");
    expect(dates(biweekly, "2026-11")).toEqual(["2026-11-06", "2026-11-20"]);
    expect(ymdFromDateUtc(advanceRecurringDate(dateFromYmd("2026-11-20"), "BIWEEKLY"))).toBe("2026-12-04");
    // Forward from an outstanding date in an earlier month too.
    expect(dates(rule("WEEKLY", "2026-10-28"), "2026-11")).toEqual(["2026-11-04", "2026-11-11", "2026-11-18", "2026-11-25"]);
  });

  it("takes a twice-a-month rule's 1st that falls on a weekend into the month before", () => {
    // Aug 1 and Aug 15 2026 are Saturdays.
    const r = rule("SEMI_MONTHLY", "2026-09-01", { anchorDay: 1, secondAnchorDay: 15, beforeWeekend: true });
    expect(dates(r, "2026-07")).toEqual(["2026-07-01", "2026-07-15", "2026-07-31"]);
    expect(dates(r, "2026-08")).toEqual(["2026-08-14"]);
  });

  it("puts nothing after the rule's end date", () => {
    expect(dates(rule("MONTHLY", "2026-11-01", { anchorDay: 1, endYmd: "2026-11-30" }), "2026-12")).toEqual([]);
  });
});
