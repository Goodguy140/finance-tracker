/**
 * The website's inactivity lock (Settings → Security): after a set time without activity the
 * browser is signed out and the page is blurred behind a sign-in dialog, optionally after an
 * "Are you still here?" warning with a countdown.
 *
 * Two halves enforce it. The page (`src/components/inactivity-lock.tsx`) watches for input, shows
 * the warning and signs out on time. The server refuses a login that has been idle past the limit
 * whatever the page did (`resolveSession`), from the activity the page reports
 * (`src/lib/inactivity-session.ts`), so a closed tab, a sleeping laptop or a page with its
 * script stopped still ends signed out. Client-safe: no server-only imports.
 */

export const INACTIVITY_LOCK_MIN_MINUTES = 1;
/** A day. Past that, the 7-day session limit is the lock. */
export const INACTIVITY_LOCK_MAX_MINUTES = 24 * 60;
export const INACTIVITY_LOCK_DEFAULT_MINUTES = 15;
export const INACTIVITY_WARNING_DEFAULT_SECONDS = 60;

/** The warning lead times offered, in seconds. 0 signs out without asking first. */
export const INACTIVITY_WARNING_CHOICES = [0, 15, 30, 60, 120, 300] as const;

/**
 * How often, at most, the page reports activity to the server. The server's idea of "last
 * active" can trail the page's by this much plus a request, which is why the server allows
 * {@link INACTIVITY_SERVER_GRACE_MS} past the limit before it refuses a login.
 */
export const INACTIVITY_REPORT_INTERVAL_MS = 30_000;
export const INACTIVITY_SERVER_GRACE_MS = 60_000;

/** A user's lock, as the page needs it. Null: off. */
export type InactivityLockConfig = { lockMs: number; warningMs: number };

export type InactivityLockPrefs = { minutes: number; warningSeconds: number };

export function inactivityLockConfig(prefs: InactivityLockPrefs | null | undefined): InactivityLockConfig | null {
  if (!prefs) return null;
  const lockMs = prefs.minutes * 60_000;
  const warningMs = prefs.warningSeconds * 1000;
  // A warning as long as the limit would greet every page load; the form refuses it, and a row
  // that somehow holds one signs out without asking rather than nagging.
  return { lockMs, warningMs: warningMs > 0 && warningMs < lockMs ? warningMs : 0 };
}

export function describeWarningChoice(seconds: number): string {
  if (seconds === 0) return "Don't ask";
  if (seconds < 60) return `${seconds} seconds before`;
  const minutes = seconds / 60;
  return `${minutes} minute${minutes === 1 ? "" : "s"} before`;
}

/** "15 minutes", "1 hour", "1 hour 30 minutes". */
export function describeLockMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} hour${hours === 1 ? "" : "s"}`);
  if (rest > 0 || hours === 0) parts.push(`${rest} minute${rest === 1 ? "" : "s"}`);
  return parts.join(" ");
}

/**
 * The Security form's fields: `enabled` ("on" when ticked), `minutes`, `warningSeconds`.
 * Returns the row to keep, or null to turn the lock off. Throws a message the form shows.
 */
export function parseInactivityLockForm(input: {
  enabled: string;
  minutes: string;
  warningSeconds: string;
}): InactivityLockPrefs | null {
  if (input.enabled !== "on") return null;
  const minutesText = input.minutes.trim();
  const minutes = /^\d+$/.test(minutesText) ? Number(minutesText) : NaN;
  if (!Number.isInteger(minutes) || minutes < INACTIVITY_LOCK_MIN_MINUTES || minutes > INACTIVITY_LOCK_MAX_MINUTES) {
    throw new Error(
      `Enter a whole number of minutes from ${INACTIVITY_LOCK_MIN_MINUTES} to ${INACTIVITY_LOCK_MAX_MINUTES} (24 hours).`,
    );
  }
  const warningSeconds = Number(input.warningSeconds.trim() || INACTIVITY_WARNING_DEFAULT_SECONDS);
  if (!(INACTIVITY_WARNING_CHOICES as readonly number[]).includes(warningSeconds)) {
    throw new Error("Pick when to ask “Are you still here?” from the list.");
  }
  if (warningSeconds * 1000 >= minutes * 60_000) {
    throw new Error("“Are you still here?” has to come before the sign-out. Pick a shorter warning or a longer time.");
  }
  return { minutes, warningSeconds };
}

/**
 * True when a change lets a login stay signed in longer without anyone there: turning the lock
 * off, or lengthening it. Those need "Confirm it's you", so a passer-by at an unlocked page
 * cannot switch the lock off; tightening it, or changing only the warning, does not.
 */
export function weakensInactivityLock(before: InactivityLockPrefs | null, after: InactivityLockPrefs | null): boolean {
  if (!before) return false;
  if (!after) return true;
  return after.minutes > before.minutes;
}

export type IdlePhase = "active" | "warning" | "locked";

/** Where a page stands `now`, given when it last saw activity. */
export function idlePhase(now: number, lastActivityAt: number, config: InactivityLockConfig): IdlePhase {
  const idle = now - lastActivityAt;
  if (idle >= config.lockMs) return "locked";
  if (config.warningMs > 0 && idle >= config.lockMs - config.warningMs) return "warning";
  return "active";
}

/** The next moment {@link idlePhase} changes, or null once locked. */
export function nextIdleDeadline(now: number, lastActivityAt: number, config: InactivityLockConfig): number | null {
  const lockAt = lastActivityAt + config.lockMs;
  const warnAt = config.warningMs > 0 ? lockAt - config.warningMs : null;
  if (warnAt != null && now < warnAt) return warnAt;
  if (now < lockAt) return lockAt;
  return null;
}

/** "4:05", "0:09": the warning's countdown. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * When the server last knew this login to be in use: the newest of the activity the page
 * reported, the sign-in itself, and the lock being turned on or changed (so a browser that never
 * reported anything, because the lock was off, gets the full time from then). Null when none is
 * known, which only a token older than the sign-in timestamp could be.
 */
export function serverLastActiveAt(input: {
  reportedAt: number | null;
  authAt: number | null;
  settingChangedAt: number | null;
}): number | null {
  const known = [input.reportedAt, input.authAt, input.settingChangedAt].filter((at): at is number => typeof at === "number");
  return known.length > 0 ? Math.max(...known) : null;
}

/** The server's check: idle past the limit, with room for reports that trail the page. */
export function isLoginIdle(input: { now: number; lastActiveAt: number | null; minutes: number }): boolean {
  if (input.lastActiveAt == null) return true;
  return input.now - input.lastActiveAt > input.minutes * 60_000 + INACTIVITY_SERVER_GRACE_MS;
}

/** Pages where nobody is signed in, so there is nothing to lock. */
const SIGNED_OUT_PATHS = ["/login", "/signup", "/forgot-password", "/reset-password", "/offline"];

export function isSignedOutPath(pathname: string): boolean {
  return SIGNED_OUT_PATHS.some((base) => pathname === base || pathname.startsWith(`${base}/`));
}

/** What `GET /api/session/activity` answers for a live login. */
export type InactivityStatus = {
  userId: string;
  email: string;
  lock: InactivityLockConfig | null;
  /** How long ago, by the server's clock, it last saw activity: an age, so clock skew does not matter. */
  idleMs: number;
  /** The login still owes its second factor (a password sign-in on an account with a passkey or app). */
  mfaPending: { factors: { passkey: boolean; totp: boolean }; recoveryCodesRemaining: number } | null;
  /** For the sign-in dialog: the server has password sign-in turned off (SSO and passkeys only). */
  passwordLoginDisabled: boolean;
};

/** Messages between tabs of this site, so activity in one keeps the others signed in. */
export type InactivityMessage =
  | { type: "activity"; at: number }
  | { type: "locked" }
  | { type: "unlocked" }
  | { type: "settings" };

export const INACTIVITY_CHANNEL = "inactivity-lock";
/** Dispatched on `window` in the tab that saved the setting; other tabs hear it on the channel. */
export const INACTIVITY_SETTINGS_EVENT = "inactivity-lock:settings";

/** Tell every open page to reload the lock settings (after Settings → Security saves them). */
export function announceInactivitySettingsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(INACTIVITY_SETTINGS_EVENT));
  try {
    const channel = new BroadcastChannel(INACTIVITY_CHANNEL);
    channel.postMessage({ type: "settings" } satisfies InactivityMessage);
    channel.close();
  } catch {
    /* no BroadcastChannel: other tabs pick it up on their next load */
  }
}
