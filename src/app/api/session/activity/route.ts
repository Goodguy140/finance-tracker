import { NextResponse } from "next/server";
import { inactivityLockConfig, serverLastActiveAt, type InactivityStatus } from "@/lib/inactivity-lock";
import { activityCookie, readReportedActivityAt } from "@/lib/inactivity-session";
import { isPasswordLoginDisabled } from "@/lib/oauth-provider-config";
import { isSameOriginRequest } from "@/lib/same-origin-request";
import { resolveSession } from "@/lib/session";
import { countUnusedRecoveryCodes } from "@/lib/webauthn";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function signedOut() {
  return NextResponse.json({ signedIn: false }, { status: 401, headers: NO_STORE });
}

/**
 * GET /api/session/activity
 *
 * What the open page needs for the inactivity lock (`src/components/inactivity-lock.tsx`): the
 * user's lock settings, how long ago the server last saw this login in use (another tab may have
 * reported activity this one missed), and, right after signing in again from the lock, whether
 * the second factor is still owed. 401 once the login is signed out, which includes idle past
 * the limit (`resolveSession`).
 */
export async function GET() {
  const resolution = await resolveSession();
  if (resolution.status !== "ok") return signedOut();
  const { loaded } = resolution;
  const lock = inactivityLockConfig(loaded.inactivityLock);
  const now = Date.now();
  const lastActiveAt = lock
    ? serverLastActiveAt({
        reportedAt: await readReportedActivityAt({ userId: loaded.user.id, sid: loaded.sid }),
        authAt: loaded.authAt,
        settingChangedAt: loaded.inactivityLock?.updatedAt.getTime() ?? null,
      })
    : null;
  const mfaPending =
    loaded.mfa.required && !loaded.mfa.verified
      ? {
          factors: { passkey: loaded.mfa.passkeyCount > 0, totp: loaded.mfa.totp },
          recoveryCodesRemaining: await countUnusedRecoveryCodes(loaded.user.id),
        }
      : null;
  const status: InactivityStatus = {
    userId: loaded.user.id,
    email: loaded.user.email,
    lock,
    idleMs: lastActiveAt == null ? 0 : Math.max(0, now - lastActiveAt),
    mfaPending,
    passwordLoginDisabled: await isPasswordLoginDisabled(),
  };
  return NextResponse.json(status, { headers: NO_STORE });
}

/**
 * POST /api/session/activity
 *
 * The page saw someone use it: the login is in use now. Sent at most every
 * `INACTIVITY_REPORT_INTERVAL_MS` while there is input, and at once for "Stay signed in". A login
 * already idle past the limit is refused rather than revived: only signing in again does that.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-site request refused." }, { status: 403 });
  const resolution = await resolveSession();
  if (resolution.status !== "ok") return signedOut();
  const { loaded } = resolution;
  const response = NextResponse.json({ ok: true }, { headers: NO_STORE });
  if (loaded.inactivityLock) {
    const cookie = activityCookie({ userId: loaded.user.id, sid: loaded.sid, at: Date.now() });
    response.cookies.set(cookie.name, cookie.value, cookie.options);
  }
  return response;
}
