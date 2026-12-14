import { describe, expect, it } from 'vitest';

import { aiActivityPath, canSeeAiActivity, changeLine, groupAiActivity, targetHref, type AiActivityEntry } from './ai-activity';

function entry(overrides: Partial<AiActivityEntry>): AiActivityEntry {
  return {
    id: Math.random().toString(36).slice(2),
    at: '2026-12-14T01:00:00.000Z',
    appId: 'c1',
    app: 'Claude (claude.ai)',
    tool: 'search_transactions',
    title: 'Search transactions',
    writes: false,
    ok: true,
    error: null,
    args: null,
    counts: null,
    details: [],
    changes: [],
    removed: false,
    targets: [],
    durationMs: 3,
    ...overrides,
  };
}

describe('the AI activity screen', () => {
  it('is offered only by servers that keep the log, and asks for one app, changes only, older pages', () => {
    expect(canSeeAiActivity({ features: ['ai-connections'] })).toBe(false);
    expect(canSeeAiActivity({ features: ['ai-connections', 'ai-activity'] })).toBe(true);
    expect(aiActivityPath({})).toBe('/api/v1/app/ai/activity');
    expect(aiActivityPath({ appId: 'c 1', changesOnly: true, before: 'x9' })).toBe('/api/v1/app/ai/activity?app=c+1&changes=1&before=x9');
  });

  it('folds reads in a row by one app and never a change', () => {
    const items = groupAiActivity([
      entry({}),
      entry({ tool: 'get_budgets' }),
      entry({ writes: true }),
      entry({ appId: 'c2' }),
    ]);
    expect(items.map((i) => (i.kind === 'reads' ? `reads:${i.entries.length}` : 'change'))).toEqual(['reads:2', 'change', 'reads:1']);
  });

  it('says what moved or why it was refused, and links only to records that still exist', () => {
    expect(changeLine(entry({ writes: true, changes: [{ field: 'title', before: 'Coffee', after: 'Tim Hortons' }] }), 'CAD')).toBe(
      'Title: Coffee → Tim Hortons',
    );
    expect(changeLine(entry({ writes: true, ok: false, error: 'This connection can only read.' }), 'CAD')).toBe('This connection can only read.');
    expect(targetHref({ type: 'transaction', id: 't1', label: 'Coffee' })).toEqual({ pathname: '/transactions/[id]', params: { id: 't1' } });
    expect(targetHref({ type: 'transaction', id: 't1', label: null })).toBeNull();
  });
});
