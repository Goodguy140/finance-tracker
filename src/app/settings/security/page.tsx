import { SecurityPanel } from "@/components/security-panel";
import { ConnectedAiApps } from "@/components/settings/connected-ai-apps";
import { InactivityLockSettings } from "@/components/settings/inactivity-lock-settings";
import { SignedInApps } from "@/components/settings/signed-in-apps";
import { PasswordSection } from "@/components/settings/you-forms";
import { SettingsCard, SettingsPage } from "@/components/settings/ui";
import { APP_DEVICE_IDLE_DAYS, listAppDevices } from "@/lib/app-devices";
import { MFA_STEP_UP_MAX_AGE_MS } from "@/lib/auth-constants";
import { MCP_CONNECTION_IDLE_DAYS } from "@/lib/mcp/config";
import { listMcpConnections, mcpScopesIncludeWrite } from "@/lib/mcp/oauth";
import { getMcpConnectorsEnabled } from "@/lib/ops-settings";
import { getAuthentikProvider, getGoogleProvider } from "@/lib/oauth-provider-config";
import { prisma } from "@/lib/prisma";
import { requireLoadedUser } from "@/lib/session";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ linked?: string | string[] }>;

/** The host a connection's sign-in returned to, or "this computer" for Claude Code's loopback address. */
function returnsTo(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    return url.protocol === "http:" ? "a program on that computer" : url.host;
  } catch {
    return "unknown";
  }
}

export default async function SecuritySettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const { user, mfa, inactivityLock } = await requireLoadedUser();
  const sp = await searchParams;
  const linkedRaw = Array.isArray(sp.linked) ? sp.linked[0] : sp.linked;
  const [passkeys, recoveryCodesRemaining, authAccounts, googleProvider, authentikProvider, totp, appDevices, aiApps, aiEnabled] = await Promise.all([
    prisma.webAuthnCredential.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, createdAt: true, lastUsedAt: true, backedUp: true },
    }),
    prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } }),
    prisma.authAccount.findMany({ where: { userId: user.id }, select: { provider: true } }),
    getGoogleProvider(),
    getAuthentikProvider(),
    prisma.totpCredential.findUnique({ where: { userId: user.id }, select: { createdAt: true } }),
    listAppDevices(user.id),
    listMcpConnections(user.id),
    getMcpConnectorsEnabled(),
  ]);
  const linkedProviders = [...new Set(authAccounts.map((a) => a.provider))];
  const hasPassword = user.passwordHash != null;

  return (
    <SettingsPage section="security">
      <SecurityPanel
        hasPassword={hasPassword}
        passkeys={passkeys.map((pk) => ({
          id: pk.id,
          name: pk.name,
          createdAt: pk.createdAt.toISOString(),
          lastUsedAt: pk.lastUsedAt ? pk.lastUsedAt.toISOString() : null,
          backedUp: pk.backedUp,
        }))}
        authenticatorSince={totp ? totp.createdAt.toISOString() : null}
        recoveryCodesRemaining={recoveryCodesRemaining}
        freshUntil={mfa.verified && mfa.verifiedAt != null ? mfa.verifiedAt + MFA_STEP_UP_MAX_AGE_MS : null}
        linkedProviders={linkedProviders}
        availableProviders={[...(googleProvider ? ["google"] : []), ...(authentikProvider ? ["authentik"] : [])]}
        linkedJustNow={linkedRaw && linkedProviders.includes(linkedRaw) ? linkedRaw : null}
      />
      <SettingsCard title="Password">
        <PasswordSection hasPassword={hasPassword} />
      </SettingsCard>
      <SettingsCard
        id="inactivity-lock"
        title="Inactivity lock"
        description="Sign this website out after a while with nobody using it. The iPhone app has its own Face ID lock."
      >
        <InactivityLockSettings
          saved={inactivityLock ? { minutes: inactivityLock.minutes, warningSeconds: inactivityLock.warningSeconds } : null}
        />
      </SettingsCard>
      <SettingsCard
        id="signed-in-apps"
        title="Signed-in apps"
        description="Phones signed in to the Finance Tracker app with this account."
      >
        <SignedInApps
          idleDays={APP_DEVICE_IDLE_DAYS}
          devices={appDevices.map((d) => ({
            id: d.id,
            name: d.name,
            platform: d.platform,
            appVersion: d.appVersion,
            createdAt: d.createdAt.toISOString(),
            lastUsedAt: d.lastUsedAt ? d.lastUsedAt.toISOString() : null,
          }))}
        />
      </SettingsCard>
      {aiEnabled || aiApps.length > 0 ? (
        <SettingsCard
          id="connected-ai-apps"
          title="Connected AI apps"
          description="AI apps such as Claude that you allowed to read your finances, and to make changes where it says so."
        >
          <ConnectedAiApps
            enabled={aiEnabled}
            idleDays={MCP_CONNECTION_IDLE_DAYS}
            connections={aiApps.map((c) => ({
              id: c.id,
              host: c.clientHost,
              name: c.clientName,
              access: mcpScopesIncludeWrite(c.scopes.split(" ")) ? "Read and change" : "Read only",
              returnsTo: returnsTo(c.redirectUri),
              createdAt: c.createdAt.toISOString(),
              lastUsedAt: c.lastUsedAt ? c.lastUsedAt.toISOString() : null,
            }))}
          />
        </SettingsCard>
      ) : null}
    </SettingsPage>
  );
}
