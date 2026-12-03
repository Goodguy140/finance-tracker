import Link from "next/link";
import { LoginForm } from "@/components/forms";
import { PurgePrivateCache } from "@/components/pwa/purge-private-cache";
import { getLoginDebugVersionLine } from "@/lib/app-version";
import { isPasswordLoginDisabled } from "@/lib/oauth-provider-config";
import { safeNextPath } from "@/lib/session";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ error?: string | string[]; next?: string | string[]; signedOut?: string | string[] }>;

const oauthErrorMessages: Record<string, string> = {
  google:
    "Google sign-in is not available right now. Ask an admin to enable Google OAuth client settings in the app.",
  authentik:
    "SSO sign-in is not available right now. Ask an admin to enable Authentik OIDC settings or set AUTHENTIK_* env vars.",
  OAuthSignin: "SSO sign-in could not be started. Check NEXTAUTH_URL and your provider redirect URIs.",
  OAuthCallback:
    "SSO callback failed (often wrong redirect_uri or lost OAuth cookies). Retry sign-in; if you use a tunnel, set AUTH_TRUST_HOST=true and restart.",
  OAuthCreateAccount: "Could not create your account from SSO.",
  AccessDenied: "Sign-in was denied.",
  AccountDisabled: "This account has been suspended. Contact your server administrator.",
  LinkRequired:
    "That sign-in belongs to an email that already has an account here, but it isn't linked yet. Sign in with your password or passkey, then link it under Settings → Security.",
  Configuration: "Auth is misconfigured (for example NEXTAUTH_SECRET or OAuth client settings).",
  Callback: "Something went wrong during the OAuth callback.",
  Default: "Sign-in failed. Try again or use email and password.",
};

function loginErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return oauthErrorMessages[code] ?? oauthErrorMessages.Default;
}

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const raw = sp.error;
  const errorCode = Array.isArray(raw) ? raw[0] : raw;
  const errorMessage = loginErrorMessage(errorCode);
  const passwordLoginDisabled = await isPasswordLoginDisabled();
  // Where to go once signed in: the phone app's sign-in page sends people here with `next`.
  const next = safeNextPath(Array.isArray(sp.next) ? sp.next[0] : sp.next);
  // Set by /api/session/stale when the inactivity lock (Settings → Security) ended the login.
  const signedOutIdle = (Array.isArray(sp.signedOut) ? sp.signedOut[0] : sp.signedOut) === "idle";

  return (
    <main className="mx-auto mt-20 max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-6 text-slate-100 shadow-xl backdrop-blur">
      <PurgePrivateCache />
      <h1 className="mb-4 text-2xl font-semibold text-slate-100">Login</h1>
      {signedOutIdle && !errorMessage ? (
        <p role="status" className="mb-4 rounded-lg border border-slate-700 bg-slate-950/50 px-3 py-2 text-sm text-slate-300">
          You were signed out because this browser had no activity for a while. Sign in again to continue.
        </p>
      ) : null}
      {errorMessage ? (
        <p className="mb-4 rounded-lg border border-amber-800/80 bg-amber-950/40 px-3 py-2 text-sm text-amber-100">
          {errorMessage}
          {errorCode ? (
            <span className="mt-1 block text-xs text-amber-200/70">(code: {errorCode})</span>
          ) : null}
        </p>
      ) : null}
      <LoginForm passwordLoginDisabled={passwordLoginDisabled} callbackPath={next} />
      <div className="mt-4 space-y-1 text-sm text-slate-400">
        {passwordLoginDisabled ? null : (
          <>
            <p>
              No account? <Link href="/signup" className="font-medium text-blue-300 hover:text-blue-200 underline">Sign up</Link>
            </p>
            <p>
              Forgot password? <Link href="/forgot-password" className="font-medium text-blue-300 hover:text-blue-200 underline">Reset it</Link>
            </p>
          </>
        )}
      </div>
      <p
        className="mt-6 border-t border-slate-800/80 pt-3 text-center font-mono text-[11px] leading-snug text-slate-500"
        title="Build / environment (for support and debugging)"
      >
        {getLoginDebugVersionLine()}
      </p>
    </main>
  );
}
