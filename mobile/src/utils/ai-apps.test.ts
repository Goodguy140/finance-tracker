import { describe, expect, it } from 'vitest';

import { canManageAiApps, confirmMethod, connectionLine, switchWarning, tidyTokenName, tokenLine } from './ai-apps';

const both = { factors: { passkey: true, code: true }, appLinking: true };
const ready = { nativeReady: true, homeServer: true, data: both };

describe('how the phone confirms it’s you before giving an AI app access', () => {
  it('uses Face ID where iOS can offer the passkey, and the authenticator code anywhere else', () => {
    expect(confirmMethod(ready)).toEqual({ ok: true, method: 'face-id' });
    expect(confirmMethod({ ...ready, homeServer: false })).toEqual({ ok: true, method: 'code' });
    expect(confirmMethod({ ...ready, nativeReady: false })).toEqual({ ok: true, method: 'code' });
    expect(confirmMethod({ ...ready, data: { ...both, appLinking: false } })).toEqual({ ok: true, method: 'code' });
    expect(confirmMethod({ ...ready, data: { ...both, factors: { passkey: false, code: true } } })).toEqual({ ok: true, method: 'code' });
  });

  it('sends the person to the website when neither works here', () => {
    expect(confirmMethod({ ...ready, homeServer: false, data: { ...both, factors: { passkey: true, code: false } } })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Face ID can't .* website/),
    });
    expect(confirmMethod({ ...ready, data: { ...both, factors: { passkey: false, code: false } } })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/no passkey or authenticator app/),
    });
  });
});

describe('what the screen says', () => {
  it('offers the screen only on servers that have it', () => {
    expect(canManageAiApps({ features: ['passkeys', 'ai-connections'] })).toBe(true);
    expect(canManageAiApps({ features: ['passkeys'] })).toBe(false);
    expect(canManageAiApps(undefined)).toBe(false);
  });

  it('describes a connection by what it may do, and Claude Code by where it returns', () => {
    const claude = { canChange: true, host: 'claude.ai', returnsTo: 'claude.ai', createdAt: '2026-12-11T15:00:00Z', lastUsedAt: '2026-12-12T09:00:00Z' };
    expect(connectionLine(claude, 'en-US')).toBe('Read and change · connected Dec 11, 2026 · used Dec 12, 2026');
    expect(connectionLine({ ...claude, canChange: false, returnsTo: 'a program on that computer', lastUsedAt: null }, 'en-US')).toBe(
      'Read only · returns to a program on that computer · connected Dec 11, 2026 · not used yet',
    );
  });

  it('describes a token, its other scopes and whether it has expired', () => {
    const token = { prefix: 'ft_abc1234', canChange: false, otherScopes: [], createdAt: '2026-12-01T00:00:00Z', lastUsedAt: null, expiresAt: '2027-03-01T00:00:00Z' };
    const now = Date.parse('2026-12-13T00:00:00Z');
    expect(tokenLine(token, now, 'en-US')).toBe('ft_abc1234… · Read only · made Dec 1, 2026 · never used · expires Mar 1, 2027');
    expect(tokenLine({ ...token, canChange: true, otherScopes: ['budgets:read'], expiresAt: null }, now, 'en-US')).toBe(
      'ft_abc1234… · Read and change · also budgets:read · made Dec 1, 2026 · never used · never expires',
    );
    expect(tokenLine({ ...token, expiresAt: '2026-12-10T00:00:00Z' }, now, 'en-US')).toMatch(/expired Dec 10, 2026$/);
  });

  it('keeps a token name of 1 to 60 characters', () => {
    expect(tidyTokenName('  Work   laptop ')).toBe('Work laptop');
    expect(tidyTokenName('   ')).toBeNull();
    expect(tidyTokenName('x'.repeat(80))).toHaveLength(60);
  });

  it('warns that turning AI apps off ends every connection on the server', () => {
    expect(switchWarning(false, 3)).toMatchObject({ confirm: 'Turn Off', message: expect.stringContaining('All 3 connections now open end.') });
    expect(switchWarning(false, 1).message).toContain('The 1 connection now open ends.');
    expect(switchWarning(true, 0)).toMatchObject({ title: 'Turn on AI apps?', confirm: 'Turn On' });
  });
});
