"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { primaryBtnClass, secondaryBtnClass } from "@/components/forms/shared";
import {
  formatCountdown,
  idlePhase,
  INACTIVITY_CHANNEL,
  INACTIVITY_REPORT_INTERVAL_MS,
  INACTIVITY_SETTINGS_EVENT,
  isSignedOutPath,
  nextIdleDeadline,
  type IdlePhase,
  type InactivityLockConfig,
  type InactivityMessage,
  type InactivityStatus,
} from "@/lib/inactivity-lock";
import { purgePrivateCaches } from "@/lib/pwa-cache";
import { signOutOfDevice } from "@/lib/sign-out";

/**
 * The page half of the inactivity lock (`src/lib/inactivity-lock.ts`), mounted once in the root
 * layout. While the signed-in user has the lock on, it watches for input, reports activity to the
 * server, asks "Are you still here?" with a countdown, and when the time runs out signs this
 * browser out and blurs the page behind a sign-in dialog, so signing back in carries on where it
 * was. Tabs share one clock over a BroadcastChannel: input in any of them keeps all of them signed
 * in, and signing in again in one unlocks the rest.
 */

// Only fetched once a page actually locks: it carries the sign-in forms.
const InactivitySignInDialog = dynamic(() => import("./inactivity-sign-in-dialog").then((m) => m.InactivitySignInDialog), {
  ssr: false,
});

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;
/** How often, at most, a tab tells the others it is in use. */
const BROADCAST_INTERVAL_MS = 5_000;

type StatusResult = { kind: "ok"; status: InactivityStatus } | { kind: "signed-out" } | { kind: "unreachable" };

export async function fetchInactivityStatus(): Promise<StatusResult> {
  try {
    // `manual`: a signed-out request is redirected to /login by the proxy, not answered 401.
    const res = await fetch("/api/session/activity", { cache: "no-store", redirect: "manual" });
    if (res.ok) return { kind: "ok", status: (await res.json()) as InactivityStatus };
    return res.status === 401 || res.type === "opaqueredirect" ? { kind: "signed-out" } : { kind: "unreachable" };
  } catch {
    return { kind: "unreachable" };
  }
}

async function reportActivity(): Promise<"ok" | "signed-out" | "unreachable"> {
  try {
    const res = await fetch("/api/session/activity", { method: "POST", cache: "no-store", redirect: "manual" });
    if (res.ok) return "ok";
    return res.status === 401 || res.type === "opaqueredirect" ? "signed-out" : "unreachable";
  } catch {
    return "unreachable";
  }
}

function openChannel(): BroadcastChannel | null {
  try {
    return new BroadcastChannel(INACTIVITY_CHANNEL);
  } catch {
    return null;
  }
}

/** Who the page was signed in as when it locked: the dialog offers their way back in. */
export type LockedAs = Pick<InactivityStatus, "userId" | "email" | "passwordLoginDisabled">;

type Engine = {
  /** "Stay signed in": counts as activity even while the warning shows. */
  stay: () => void;
};

export function InactivityLock() {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const signedOutPage = isSignedOutPath(pathname);
  const [status, setStatus] = useState<InactivityStatus | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [phase, setPhase] = useState<IdlePhase>("active");
  const [lockAt, setLockAt] = useState<number | null>(null);
  const [lockedAs, setLockedAs] = useState<LockedAs | null>(null);
  // The sign-out request has landed: until then a sign-in could have its new cookie cleared by it.
  const [signedOut, setSignedOut] = useState(false);
  const engineRef = useRef<Engine | null>(null);

  // The user's lock settings: on load, and again whenever Settings → Security saves them.
  useEffect(() => {
    if (signedOutPage) return;
    let cancelled = false;
    void fetchInactivityStatus().then((result) => {
      if (cancelled) return;
      if (result.kind === "ok") {
        // The server answered for this login, so it is live: nothing stays locked from before.
        setPhase("active");
        setLockedAs(null);
        setSignedOut(false);
      }
      setStatus(result.kind === "ok" ? result.status : null);
    });
    return () => {
      cancelled = true;
    };
  }, [signedOutPage, reloadKey]);

  useEffect(() => {
    const reload = () => setReloadKey((k) => k + 1);
    window.addEventListener(INACTIVITY_SETTINGS_EVENT, reload);
    return () => window.removeEventListener(INACTIVITY_SETTINGS_EVENT, reload);
  }, []);

  const userId = signedOutPage ? null : (status?.userId ?? null);
  const lockMs = status?.lock?.lockMs ?? null;
  const warningMs = status?.lock?.warningMs ?? null;

  useEffect(() => {
    // Signed in again in another tab: the login is live, so this one opens too, with fresh data.
    const unlockedElsewhere = () => {
      setPhase("active");
      setLockedAs(null);
      setSignedOut(false);
      setReloadKey((k) => k + 1);
      router.refresh();
    };
    if (!userId || !status || lockMs == null || warningMs == null) {
      engineRef.current = null;
      // Other tabs still say when settings change, so turning the lock on reaches this one.
      const channel = openChannel();
      if (channel) {
        channel.onmessage = (e: MessageEvent<InactivityMessage>) => {
          if (e.data?.type === "settings") setReloadKey((k) => k + 1);
          else if (e.data?.type === "unlocked") unlockedElsewhere();
        };
      }
      return () => channel?.close();
    }
    const config: InactivityLockConfig = { lockMs, warningMs };
    const identity: LockedAs = {
      userId,
      email: status.email,
      passwordLoginDisabled: status.passwordLoginDisabled,
    };
    const channel = openChannel();
    let disposed = false;
    let current: IdlePhase = "active";
    // Loading the page is using it.
    let last = Date.now();
    let lastReport = 0;
    let lastBroadcast = 0;
    let reportTimer: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;

    const show = (next: IdlePhase) => {
      current = next;
      setPhase(next);
      setLockAt(next === "warning" ? last + config.lockMs : null);
    };

    const lockHere = () => {
      if (current === "locked") return;
      clearTimeout(deadlineTimer);
      clearTimeout(reportTimer);
      deadlineTimer = reportTimer = undefined;
      setLockedAs(identity);
      show("locked");
    };

    /** The server had already ended the login (its own limit, or a sign-out in another tab). */
    const alreadySignedOut = () => {
      setSignedOut(true);
      lockHere();
      void purgePrivateCaches();
    };

    const report = async () => {
      reportTimer = undefined;
      lastReport = Date.now();
      // The server has already refused this login (its own limit, or another tab signed out).
      if ((await reportActivity()) === "signed-out" && !disposed) alreadySignedOut();
    };

    /** Reports at most every INACTIVITY_REPORT_INTERVAL_MS, with a trailing one for input in between. */
    const scheduleReport = (now: boolean) => {
      if (current === "locked") return;
      const due = lastReport + INACTIVITY_REPORT_INTERVAL_MS;
      if (now || Date.now() >= due) {
        clearTimeout(reportTimer);
        void report();
      } else if (!reportTimer) {
        reportTimer = setTimeout(() => void report(), due - Date.now());
      }
    };

    const scheduleDeadline = () => {
      clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
      if (current === "locked") return;
      const at = nextIdleDeadline(Date.now(), last, config);
      deadlineTimer = setTimeout(() => void check(), at == null ? 0 : Math.max(0, at - Date.now()) + 25);
    };

    const signOutHere = async () => {
      lockHere();
      channel?.postMessage({ type: "locked" } satisfies InactivityMessage);
      try {
        await fetch("/api/session/idle-sign-out", { method: "POST", cache: "no-store", redirect: "manual" });
      } catch {
        // Offline: the server refuses the login on its own once the time is up.
      }
      await purgePrivateCaches();
      if (!disposed) setSignedOut(true);
    };

    /** At a deadline: warn or sign out, after asking the server whether another tab was in use. */
    const check = async () => {
      deadlineTimer = undefined;
      if (disposed || current === "locked" || checking) return;
      const due = idlePhase(Date.now(), last, config);
      if (due === "active" || (due === "warning" && current === "warning")) {
        scheduleDeadline();
        return;
      }
      checking = true;
      const server = await fetchInactivityStatus();
      checking = false;
      // Another tab's message may have locked this one while the request was out.
      if (disposed || (current as IdlePhase) === "locked") return;
      if (server.kind === "signed-out") {
        alreadySignedOut();
        return;
      }
      if (server.kind === "ok") {
        const lock = server.status.lock;
        if (server.status.userId !== userId || lock?.lockMs !== config.lockMs || lock?.warningMs !== config.warningMs) {
          // Settings changed somewhere this tab did not hear about: start over with them.
          setStatus(server.status);
          return;
        }
        // An age, not a time: the server's clock need not agree with this one.
        last = Math.max(last, Date.now() - server.status.idleMs);
      }
      const now = idlePhase(Date.now(), last, config);
      if (now === "locked") {
        await signOutHere();
        return;
      }
      if (now !== current) show(now);
      scheduleDeadline();
    };

    const markActive = (at: number, how: "input" | "explicit" | "other-tab") => {
      if (current === "locked" || at <= last) return;
      // The warning wants an answer: a nudge of the mouse behind it is not one.
      if (current === "warning" && how === "input") return;
      last = at;
      if (current === "warning") show("active");
      if (how !== "other-tab") {
        if (how === "explicit" || at - lastBroadcast >= BROADCAST_INTERVAL_MS) {
          lastBroadcast = at;
          channel?.postMessage({ type: "activity", at } satisfies InactivityMessage);
        }
        scheduleReport(how === "explicit");
      }
      // A pending deadline re-reads `last` when it fires, so only an idle timer needs setting.
      if (!deadlineTimer) scheduleDeadline();
    };

    if (channel) {
      channel.onmessage = (e: MessageEvent<InactivityMessage>) => {
        const msg = e.data;
        if (!msg || disposed) return;
        if (msg.type === "activity") markActive(msg.at, "other-tab");
        else if (msg.type === "locked") {
          setSignedOut(true);
          lockHere();
        } else if (msg.type === "unlocked") {
          current = "active";
          unlockedElsewhere();
        } else if (msg.type === "settings") setReloadKey((k) => k + 1);
      };
    }

    const onInput = () => markActive(Date.now(), "input");
    // A tab in the background, or a laptop asleep, may have missed its timer: look again on return.
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);

    engineRef.current = { stay: () => markActive(Date.now(), "explicit") };
    scheduleReport(true);
    scheduleDeadline();

    return () => {
      disposed = true;
      engineRef.current = null;
      clearTimeout(deadlineTimer);
      clearTimeout(reportTimer);
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onInput, { capture: true });
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
      channel?.close();
      // Turned off or signed out elsewhere: nothing stays shown from the old settings.
      if (current === "warning") setPhase("active");
    };
  }, [userId, status, lockMs, warningMs, router]);

  if (phase === "active") return null;
  if (phase === "warning" && lockAt != null) {
    return (
      <StillHereWarning
        lockAt={lockAt}
        onStay={() => engineRef.current?.stay()}
        onSignOut={() => void signOutOfDevice()}
      />
    );
  }
  if (phase === "locked" && lockedAs) {
    return (
      <LockedOverlay>
        <InactivitySignInDialog
          lockedAs={lockedAs}
          ready={signedOut}
          minutes={lockMs != null ? Math.round(lockMs / 60_000) : null}
          onUnlocked={(next) => {
            if (next.userId !== lockedAs.userId) {
              // Someone else signed in: nothing of the previous page may stay on screen, so a
              // full load rather than a client navigation that would keep it in memory.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              window.location.assign("/");
              return;
            }
            try {
              const channel = new BroadcastChannel(INACTIVITY_CHANNEL);
              channel.postMessage({ type: "unlocked" } satisfies InactivityMessage);
              channel.close();
            } catch {
              /* other tabs unlock on their next look at the server */
            }
            setPhase("active");
            setLockedAs(null);
            setSignedOut(false);
            // A fresh status starts the clock again; the refresh re-renders the page for the new login.
            setStatus(next);
            router.refresh();
          }}
        />
      </LockedOverlay>
    );
  }
  return null;
}

/**
 * Puts the rest of the page out of reach (focus, clicks, screen readers) and blurs it
 * (`[data-inactivity-blur]` in globals.css). The page itself is blurred rather than seen through
 * a `backdrop-filter`, which some renderers draw with the text still legible at large radii.
 */
function useCoverPage(ref: React.RefObject<HTMLElement | null>, blur: "light" | "heavy") {
  useEffect(() => {
    const overlay = ref.current;
    if (!overlay) return;
    const touched: Element[] = [];
    for (const el of Array.from(document.body.children)) {
      if (el === overlay || el.contains(overlay) || el.hasAttribute("inert") || el.tagName === "SCRIPT") continue;
      el.setAttribute("inert", "");
      el.setAttribute("data-inactivity-blur", blur);
      touched.push(el);
    }
    return () => {
      for (const el of touched) {
        el.removeAttribute("inert");
        el.removeAttribute("data-inactivity-blur");
      }
    };
  }, [ref, blur]);
}

function StillHereWarning({ lockAt, onStay, onSignOut }: { lockAt: number; onStay: () => void; onSignOut: () => void }) {
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useCoverPage(overlayRef, "light");

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={overlayRef}
      data-testid="inactivity-warning"
      className="fixed inset-0 z-[1000] flex items-end justify-center bg-slate-950/70 p-4 sm:items-center"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl"
      >
        <div className="space-y-1">
          <h2 id={titleId} className="text-lg font-semibold">
            Are you still here?
          </h2>
          <p className="text-sm text-slate-400">There has been no activity for a while, so you will be signed out in</p>
        </div>
        <p className="text-center font-mono text-4xl font-semibold tabular-nums text-slate-50" aria-label="Time left">
          {formatCountdown(lockAt - now)}
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onSignOut} className={secondaryBtnClass}>
            Sign out
          </button>
          <button type="button" onClick={onStay} autoFocus className={primaryBtnClass}>
            Stay signed in
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function LockedOverlay({ children }: { children: React.ReactNode }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  useCoverPage(overlayRef, "heavy");
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={overlayRef}
      data-testid="inactivity-lock"
      className="fixed inset-0 z-[1000] flex items-center justify-center overflow-y-auto bg-slate-950/60 p-4"
    >
      {children}
    </div>,
    document.body,
  );
}
