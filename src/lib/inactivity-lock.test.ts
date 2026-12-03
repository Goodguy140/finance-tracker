import { describe, expect, it } from "vitest";
import {
  formatCountdown,
  idlePhase,
  inactivityLockConfig,
  INACTIVITY_SERVER_GRACE_MS,
  isLoginIdle,
  nextIdleDeadline,
  parseInactivityLockForm,
  serverLastActiveAt,
  weakensInactivityLock,
} from "./inactivity-lock";

const form = (minutes: string, warningSeconds = "60", enabled = "on") => ({ enabled, minutes, warningSeconds });

describe("parseInactivityLockForm", () => {
  it("reads a lock, and unticked as off whatever the other fields say", () => {
    expect(parseInactivityLockForm(form("15", "120"))).toEqual({ minutes: 15, warningSeconds: 120 });
    expect(parseInactivityLockForm(form("15", "0"))).toEqual({ minutes: 15, warningSeconds: 0 });
    expect(parseInactivityLockForm(form("nonsense", "7", ""))).toBeNull();
  });

  it("refuses a time outside 1 minute to 24 hours, or not a whole number", () => {
    for (const minutes of ["0", "1441", "", "1.5", "-5", "abc"]) {
      expect(() => parseInactivityLockForm(form(minutes))).toThrow(/whole number of minutes/);
    }
    expect(parseInactivityLockForm(form("1440", "300"))).toEqual({ minutes: 1440, warningSeconds: 300 });
  });

  it("refuses a warning that is not offered, or that would come at or after the sign-out", () => {
    expect(() => parseInactivityLockForm(form("15", "45"))).toThrow(/from the list/);
    expect(() => parseInactivityLockForm(form("1", "60"))).toThrow(/before the sign-out/);
    expect(parseInactivityLockForm(form("1", "30"))).toEqual({ minutes: 1, warningSeconds: 30 });
  });
});

describe("weakensInactivityLock", () => {
  const lock = { minutes: 15, warningSeconds: 60 };

  it("is weaker to turn it off or make it longer", () => {
    expect(weakensInactivityLock(lock, null)).toBe(true);
    expect(weakensInactivityLock(lock, { minutes: 16, warningSeconds: 60 })).toBe(true);
  });

  it("is not weaker to turn it on, shorten it, or change only the warning", () => {
    expect(weakensInactivityLock(null, lock)).toBe(false);
    expect(weakensInactivityLock(null, null)).toBe(false);
    expect(weakensInactivityLock(lock, { minutes: 5, warningSeconds: 60 })).toBe(false);
    expect(weakensInactivityLock(lock, { minutes: 15, warningSeconds: 0 })).toBe(false);
  });
});

describe("the page's clock", () => {
  const config = { lockMs: 60_000, warningMs: 30_000 };

  it("warns for the last stretch, then locks", () => {
    expect(idlePhase(29_999, 0, config)).toBe("active");
    expect(idlePhase(30_000, 0, config)).toBe("warning");
    expect(idlePhase(59_999, 0, config)).toBe("warning");
    expect(idlePhase(60_000, 0, config)).toBe("locked");
  });

  it("goes straight to locked without a warning", () => {
    const noWarning = { lockMs: 60_000, warningMs: 0 };
    expect(idlePhase(59_999, 0, noWarning)).toBe("active");
    expect(idlePhase(60_000, 0, noWarning)).toBe("locked");
    expect(nextIdleDeadline(10, 0, noWarning)).toBe(60_000);
  });

  it("names each next change, counted from the last activity", () => {
    expect(nextIdleDeadline(1_000, 500, config)).toBe(30_500);
    expect(nextIdleDeadline(30_500, 500, config)).toBe(60_500);
    expect(nextIdleDeadline(60_500, 500, config)).toBeNull();
  });

  it("drops a warning as long as the lock rather than warning at once", () => {
    expect(inactivityLockConfig({ minutes: 1, warningSeconds: 60 })).toEqual({ lockMs: 60_000, warningMs: 0 });
    expect(inactivityLockConfig({ minutes: 2, warningSeconds: 60 })).toEqual({ lockMs: 120_000, warningMs: 60_000 });
    expect(inactivityLockConfig(null)).toBeNull();
  });

  it("counts down in minutes and seconds, rounding up", () => {
    expect(formatCountdown(59_001)).toBe("1:00");
    expect(formatCountdown(9_000)).toBe("0:09");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});

describe("the server's check", () => {
  it("counts from the newest of reported activity, the sign-in and the lock being set", () => {
    expect(serverLastActiveAt({ reportedAt: 5, authAt: 9, settingChangedAt: 7 })).toBe(9);
    expect(serverLastActiveAt({ reportedAt: null, authAt: 3, settingChangedAt: 8 })).toBe(8);
    expect(serverLastActiveAt({ reportedAt: null, authAt: null, settingChangedAt: null })).toBeNull();
  });

  it("refuses a login only once the limit and the grace for late reports have both passed", () => {
    const limit = 15 * 60_000 + INACTIVITY_SERVER_GRACE_MS;
    expect(isLoginIdle({ now: limit, lastActiveAt: 0, minutes: 15 })).toBe(false);
    expect(isLoginIdle({ now: limit + 1, lastActiveAt: 0, minutes: 15 })).toBe(true);
    expect(isLoginIdle({ now: 0, lastActiveAt: null, minutes: 15 })).toBe(true);
  });
});
