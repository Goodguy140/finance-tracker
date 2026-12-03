"use server";

import { revalidatePath } from "next/cache";
import { AUDIT_ACTIONS, recordAuditLog } from "@/lib/audit-log";
import { parseInactivityLockForm, weakensInactivityLock } from "@/lib/inactivity-lock";
import { stampActivity } from "@/lib/inactivity-session";
import { prisma } from "@/lib/prisma";
import { requireRecentIdentity } from "@/lib/recent-identity";
import { requireLoadedUser } from "@/lib/session";
import { formActionWithResult, getFormValue } from "./_helpers";

/**
 * Settings → Security → Inactivity lock. Turning it off or lengthening it needs a recent
 * "Confirm it's you" (the form asks first), so someone at a page left signed in cannot quietly
 * switch the lock off; tightening it does not.
 */
export const saveInactivityLockAction = formActionWithResult(async (formData: FormData): Promise<{ ok: true }> => {
  const next = parseInactivityLockForm({
    enabled: getFormValue(formData, "enabled"),
    minutes: getFormValue(formData, "minutes"),
    warningSeconds: getFormValue(formData, "warningSeconds"),
  });
  const loaded = await requireLoadedUser();
  const before = loaded.inactivityLock
    ? { minutes: loaded.inactivityLock.minutes, warningSeconds: loaded.inactivityLock.warningSeconds }
    : null;
  if (weakensInactivityLock(before, next)) await requireRecentIdentity();

  const userId = loaded.user.id;
  if (next) {
    await prisma.inactivityLockSetting.upsert({
      where: { userId },
      create: { userId, ...next },
      update: next,
    });
  } else {
    await prisma.inactivityLockSetting.deleteMany({ where: { userId } });
  }
  // The person saving is plainly here: count from now, not from their last report.
  await stampActivity({ userId, sid: loaded.sid });
  await recordAuditLog(prisma, {
    userId,
    action: AUDIT_ACTIONS.inactivity_lock_updated,
    metadata: next ? { minutes: next.minutes, warningSeconds: next.warningSeconds } : { enabled: false },
  });
  revalidatePath("/settings/security");
  return { ok: true };
});
