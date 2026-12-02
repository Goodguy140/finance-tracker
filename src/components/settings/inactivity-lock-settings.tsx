"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveInactivityLockAction } from "@/app/actions/inactivity-lock";
import { inputClass, primaryBtnClass } from "@/components/forms/shared";
import { useConfirmIdentity } from "@/components/mfa/confirm-identity";
import { isActionFailure } from "@/lib/action-result";
import {
  announceInactivitySettingsChanged,
  describeLockMinutes,
  describeWarningChoice,
  INACTIVITY_LOCK_DEFAULT_MINUTES,
  INACTIVITY_LOCK_MAX_MINUTES,
  INACTIVITY_LOCK_MIN_MINUTES,
  INACTIVITY_WARNING_CHOICES,
  INACTIVITY_WARNING_DEFAULT_SECONDS,
  parseInactivityLockForm,
  weakensInactivityLock,
  type InactivityLockPrefs,
} from "@/lib/inactivity-lock";

/**
 * Settings → Security → Inactivity lock. Saved per user, so it follows them to every browser
 * they sign in on; the iPhone app keeps its own Face ID lock.
 */
export function InactivityLockSettings({ saved }: { saved: InactivityLockPrefs | null }) {
  const router = useRouter();
  const confirmIdentity = useConfirmIdentity();
  const [enabled, setEnabled] = useState(saved != null);
  const [minutes, setMinutes] = useState(String(saved?.minutes ?? INACTIVITY_LOCK_DEFAULT_MINUTES));
  const [warningSeconds, setWarningSeconds] = useState(String(saved?.warningSeconds ?? INACTIVITY_WARNING_DEFAULT_SECONDS));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(null);
    const fields = { enabled: enabled ? "on" : "", minutes, warningSeconds };
    let next: InactivityLockPrefs | null;
    try {
      next = parseInactivityLockForm(fields);
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "Check the fields and try again." });
      return;
    }
    startTransition(async () => {
      // Off, or longer: only the account's owner may loosen it (the server checks this too).
      if (weakensInactivityLock(saved, next)) {
        try {
          if (!(await confirmIdentity())) return;
        } catch (err) {
          setMessage({ ok: false, text: err instanceof Error ? err.message : "Confirm it's you, then try again." });
          return;
        }
      }
      const formData = new FormData();
      for (const [key, value] of Object.entries(fields)) formData.set(key, value);
      const result = await saveInactivityLockAction(formData);
      if (isActionFailure(result)) {
        setMessage({ ok: false, text: result.error });
        return;
      }
      setMessage({
        ok: true,
        text: next
          ? `Saved. You'll be signed out after ${describeLockMinutes(next.minutes)} without activity.`
          : "Saved. The inactivity lock is off.",
      });
      announceInactivitySettingsChanged();
      router.refresh();
    });
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4" data-testid="inactivity-lock-settings">
      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          name="enabled"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-blue-500"
        />
        <span className="text-sm font-medium text-slate-200">Sign me out when I&apos;m inactive</span>
      </label>
      <fieldset disabled={!enabled || pending} className="grid gap-4 disabled:opacity-60 sm:grid-cols-2">
        <label className="block space-y-1.5">
          <span className="text-sm font-medium text-slate-200">Minutes without activity</span>
          <input
            name="minutes"
            type="number"
            inputMode="numeric"
            min={INACTIVITY_LOCK_MIN_MINUTES}
            max={INACTIVITY_LOCK_MAX_MINUTES}
            step={1}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            className={inputClass}
          />
          <span className="block text-xs text-slate-500">
            {INACTIVITY_LOCK_MIN_MINUTES} to {INACTIVITY_LOCK_MAX_MINUTES} (24 hours).
          </span>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium text-slate-200">Ask &ldquo;Are you still here?&rdquo;</span>
          <select
            name="warningSeconds"
            value={warningSeconds}
            onChange={(e) => setWarningSeconds(e.target.value)}
            className={inputClass}
          >
            {INACTIVITY_WARNING_CHOICES.map((seconds) => (
              <option key={seconds} value={String(seconds)}>
                {describeWarningChoice(seconds)}
              </option>
            ))}
          </select>
          <span className="block text-xs text-slate-500">With a countdown and a Stay signed in button.</span>
        </label>
      </fieldset>
      <p className="text-xs text-slate-500">
        Moving the mouse, typing, scrolling or tapping in any tab counts as activity, and keeps every tab of this site
        signed in. When the time runs out the page is blurred and you sign in again right there. The server ends an idle
        sign-in on its own too, so a closed tab or a sleeping computer is signed out as well. Turning the lock off or
        making it longer asks you to confirm it&apos;s you.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={primaryBtnClass}>
          {pending ? "Saving…" : "Save inactivity lock"}
        </button>
        {message ? (
          <p role="status" className={`text-sm ${message.ok ? "text-emerald-300" : "text-red-300"}`}>
            {message.text}
          </p>
        ) : null}
      </div>
    </form>
  );
}
