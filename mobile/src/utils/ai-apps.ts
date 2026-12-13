import type { Me } from '@/api/types';
import { formatDate } from '@/utils/dates';

/**
 * The phone side of AI apps (`src/lib/api-v1/ai-connections.ts` on the server): Claude and the
 * other apps connected to the account, Claude Code tokens and, for a server admin, the switch
 * for the whole server. Pure functions only; `src/screens/settings/ai-apps.tsx` draws them.
 */

export const AI_PATH = '/api/v1/app/ai';

export type AiConnection = {
  id: string;
  name: string;
  host: string;
  /** Allowed to make changes (the write tools) as well as read. */
  canChange: boolean;
  returnsTo: string;
  createdAt: string;
  lastUsedAt: string | null;
};

export type AiToken = {
  id: string;
  name: string;
  prefix: string;
  canChange: boolean;
  /** What else it may do over the API, in the website's words (`budgets:read`). */
  otherScopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

/** `GET /api/v1/app/ai`. */
export type AppAi = {
  enabled: boolean;
  connectorUrl: string;
  idleDays: number;
  connections: AiConnection[];
  tokens: AiToken[];
  factors: { passkey: boolean; code: boolean };
  appLinking: boolean;
  admin: { enabled: boolean; pinned: boolean; connections: number } | null;
};

/** `POST /api/v1/app/ai/tokens`: the new token, shown once. */
export type CreatedAiToken = {
  token: Pick<AiToken, 'id' | 'name' | 'prefix' | 'canChange' | 'expiresAt'>;
  secret: string;
  command: string;
  enabled: boolean;
};

/** Whether the server has the AI apps screen. */
export function canManageAiApps(me: Pick<Me, 'features'> | undefined): boolean {
  return me?.features?.includes('ai-connections') ?? false;
}

export type ConfirmMethod = 'face-id' | 'code';

/**
 * How this phone can confirm it's you before giving an AI app access, or why it can't. Face ID
 * signs with one of the account's passkeys, which iOS only offers for the server the build was
 * made for, once that server names the app; anywhere else an authenticator code does.
 */
export function confirmMethod(input: {
  nativeReady: boolean;
  homeServer: boolean;
  data: Pick<AppAi, 'factors' | 'appLinking'>;
}): { ok: true; method: ConfirmMethod } | { ok: false; reason: string } {
  const { nativeReady, homeServer, data } = input;
  if (data.factors.passkey && homeServer && nativeReady && data.appLinking) return { ok: true, method: 'face-id' };
  if (data.factors.code) return { ok: true, method: 'code' };
  if (data.factors.passkey) {
    return {
      ok: false,
      reason: "Face ID can't confirm it's you on this server from the app, and your account has no authenticator app, so do this on the website.",
    };
  }
  return { ok: false, reason: 'Your account has no passkey or authenticator app to confirm it’s you, so do this on the website.' };
}

const day = (iso: string, locale?: string) => formatDate(iso.slice(0, 10), locale);

/** "Read and change · connected Dec 11, 2026 · used Dec 12, 2026". */
export function connectionLine(c: Pick<AiConnection, 'canChange' | 'createdAt' | 'lastUsedAt' | 'returnsTo' | 'host'>, locale?: string): string {
  return [
    c.canChange ? 'Read and change' : 'Read only',
    c.returnsTo !== c.host ? `returns to ${c.returnsTo}` : null,
    `connected ${day(c.createdAt, locale)}`,
    c.lastUsedAt ? `used ${day(c.lastUsedAt, locale)}` : 'not used yet',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** "ft_abc1234… · Read only · made Dec 11, 2026 · never used · expires Mar 11, 2027". */
export function tokenLine(t: Pick<AiToken, 'prefix' | 'canChange' | 'otherScopes' | 'createdAt' | 'lastUsedAt' | 'expiresAt'>, now = Date.now(), locale?: string): string {
  const expiry = !t.expiresAt ? 'never expires' : Date.parse(t.expiresAt) <= now ? `expired ${day(t.expiresAt, locale)}` : `expires ${day(t.expiresAt, locale)}`;
  return [
    `${t.prefix}…`,
    t.canChange ? 'Read and change' : 'Read only',
    t.otherScopes.length ? `also ${t.otherScopes.join(', ')}` : null,
    `made ${day(t.createdAt, locale)}`,
    t.lastUsedAt ? `used ${day(t.lastUsedAt, locale)}` : 'never used',
    expiry,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The lifetimes a token can have, as the website offers them. */
export const TOKEN_EXPIRY_CHOICES = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
] as const;

export type TokenExpiry = (typeof TOKEN_EXPIRY_CHOICES)[number]['value'];

/** A token's name as the server keeps it: 1 to 60 characters. Null when there is nothing to keep. */
export function tidyTokenName(raw: string): string | null {
  const name = raw.trim().replace(/\s+/g, ' ').slice(0, 60).trim();
  return name || null;
}

/** What turning the server's switch on or off means, for the dialog that asks first. */
export function switchWarning(on: boolean, connections: number): { title: string; message: string; confirm: string } {
  if (on) {
    return {
      title: 'Turn on AI apps?',
      message: 'Each person on this server can then let Claude read their own finances, and make changes if they allow it.',
      confirm: 'Turn On',
    };
  }
  const ending =
    connections === 0 ? 'No AI apps are connected now.' : connections === 1 ? 'The 1 connection now open ends.' : `All ${connections} connections now open end.`;
  return {
    title: 'Turn off AI apps?',
    message: `No AI app can connect to this server until it is turned on again. ${ending} Turning it on later brings none of them back.`,
    confirm: 'Turn Off',
  };
}
