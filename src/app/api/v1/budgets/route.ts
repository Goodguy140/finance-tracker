import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { API_SCOPES, authenticateApiToken } from "@/lib/api-token";
import { loadAppBudgets } from "@/lib/api-v1/budgets";
import { parseAppPeriod } from "@/lib/api-v1/period";
import { enforceSlidingWindowRateLimit, RateLimitExceededError } from "@/lib/rate-limit";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { prisma } from "@/lib/prisma";

// Token-authenticated, no cookies; never cached.
export const dynamic = "force-dynamic";

const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * GET /api/v1/budgets?month=YYYY-MM
 * Returns the authenticated user's current-month budget-vs-actual. `range=ytd` (through `month`) or
 * `range=custom&from=YYYY-MM-DD&to=YYYY-MM-DD` adds each budget up over the months the period
 * touches, against its spending, as the dashboard's Budgets card does; `period` says which.
 * Auth: `Authorization: Bearer <personal access token>` with scope `budgets:read`, or a phone
 * app device token.
 */
export async function GET(request: Request) {
  const auth = await authenticateApiToken(request, API_SCOPES.budgetsRead);
  if (auth.status === "unauthorized") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (auth.status === "forbidden") {
    return NextResponse.json(
      { error: "Token is missing the required scope 'budgets:read'." },
      { status: 403 },
    );
  }

  try {
    await enforceSlidingWindowRateLimit(
      `api:budgets:${auth.token.id}`,
      RATE_LIMIT_MAX,
      RATE_LIMIT_WINDOW_MS,
      "Rate limit exceeded. Try again shortly.",
    );
  } catch (err) {
    if (!(err instanceof RateLimitExceededError)) throw err;
    return NextResponse.json(
      { error: "Rate limit exceeded. Try again shortly." },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  }

  const parsed = parseAppPeriod(new URL(request.url).searchParams, auth.user.timezone);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { period } = parsed;
  const body = await loadAppBudgets(auth.user, period);

  // The phone app's reads are not audited, as the website's are not (see transactions).
  if (auth.token.kind === "token") {
    await recordAuditLog(prisma, {
      userId: auth.user.id,
      action: AUDIT_ACTIONS.api_budgets_read,
      targetType: "personal_access_token",
      targetId: auth.token.id,
      metadata: { periodMonth: period.ym, ...(period.range === "month" ? {} : { range: period.range }) },
      headers: await headers(),
    });
  }

  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
