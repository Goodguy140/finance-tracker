import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { useState, type ReactElement } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { apiGet } from '@/api/client';
import { errorText, useApiQuery } from '@/api/query';
import type { Me } from '@/api/types';
import { FormButton, formStyles } from '@/components/form';
import { ListRow } from '@/components/list-row';
import { LoadState } from '@/components/load-state';
import { ScreenScrollView } from '@/components/screen-scroll';
import { Section } from '@/components/section';
import { Spacing } from '@/constants/theme';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/session/session-provider';
import {
  aiActivityDays,
  aiActivityPath,
  changeLine,
  countsLine,
  fieldLabel,
  formatValue,
  readsLine,
  targetHref,
  targetKind,
  type AiActivityEntry,
  type AiActivityPage,
} from '@/utils/ai-activity';
import { localToday, relativeDay } from '@/utils/dates';

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * Settings → AI Apps → Activity: every tool an AI app called on the person's finances, newest
 * first, for one app (`?app=`, named by `?name=`) or all of them. Changes show what moved with
 * a row for each record they touched; a run of reads folds into one grey row. Tap a change or a
 * run of reads to see what the app sent.
 */
export function AiActivityScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { session } = useSession();
  const params = useLocalSearchParams<{ app?: string; name?: string }>();
  const appId = typeof params.app === 'string' && params.app ? params.app : null;
  const [changesOnly, setChangesOnly] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const currency = useApiQuery<Me>('/api/v1/me').data?.user.currency ?? 'CAD';

  const query = useInfiniteQuery({
    queryKey: ['api', 'ai-activity', appId, changesOnly],
    queryFn: ({ pageParam }) => apiGet<AiActivityPage>(session!, aiActivityPath({ appId, changesOnly, before: pageParam })),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(session),
  });
  const { refreshing, onRefresh } = usePullToRefresh(query.refetch);
  const entries = query.data?.pages.flatMap((p) => p.entries) ?? [];
  const retentionDays = query.data?.pages[0]?.retentionDays ?? 90;
  const today = localToday();

  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** A change: its summary (tap for details), then a row for each record it touched. */
  function changeRows(entry: AiActivityEntry): ReactElement[] {
    const isOpen = open.has(entry.id);
    const rows: ReactElement[] = [
      <Pressable
        key={entry.id}
        onPress={() => toggle(entry.id)}
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        accessibilityHint={isOpen ? 'Hides what the app sent' : 'Shows what the app sent'}
        style={styles.stack}>
        <View style={styles.headline}>
          {entry.ok ? null : <Text style={[styles.badge, { color: theme.danger, borderColor: theme.danger }]}>Refused</Text>}
          <Text style={[styles.title, { color: theme.text }]}>{entry.title}</Text>
        </View>
        <Text style={[styles.small, { color: theme.textSecondary }]}>
          {time(entry.at)} · {entry.app}
        </Text>
        <Text style={[styles.body, { color: entry.ok ? theme.text : theme.danger }]}>{changeLine(entry, currency)}</Text>
      </Pressable>,
    ];
    for (const target of entry.targets) {
      const href = targetHref(target);
      rows.push(
        <ListRow
          key={`${entry.id}:${target.type}:${target.id}`}
          label={target.label ?? 'No longer exists'}
          subtitle={targetKind(target.type)}
          onPress={href ? () => router.push(href) : undefined}
        />,
      );
    }
    if (isOpen) rows.push(<Details key={`${entry.id}:details`} entry={entry} currency={currency} />);
    return rows;
  }

  /** A run of reads: one grey row, and each read with its inputs once tapped. */
  function readRows(reads: AiActivityEntry[]): ReactElement[] {
    const id = `reads:${reads[0].id}`;
    const isOpen = open.has(id);
    const titles = [...new Set(reads.map((e) => e.title))];
    const failed = reads.filter((e) => !e.ok).length;
    const rows: ReactElement[] = [
      <Pressable
        key={id}
        onPress={() => toggle(id)}
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        accessibilityHint={isOpen ? 'Hides each read' : 'Shows each read'}
        style={styles.stack}>
        <Text style={[styles.small, { color: theme.textSecondary }]}>
          {readsLine(reads, time)} · {reads[0].app}
        </Text>
        <Text style={[styles.small, { color: theme.textSecondary }]} numberOfLines={isOpen ? undefined : 1}>
          {titles.join(', ')}
          {failed > 0 ? ` · ${failed} failed` : ''}
        </Text>
      </Pressable>,
    ];
    if (isOpen) {
      for (const read of reads) {
        const counts = countsLine(read.counts);
        const inputs = Object.entries(read.args ?? {})
          .map(([key, value]) => `${fieldLabel(key)}: ${formatValue(key, value, currency)}`)
          .join(' · ');
        rows.push(
          <View key={read.id} style={styles.stack}>
            <Text style={[styles.body, { color: read.ok ? theme.text : theme.danger }]}>
              {read.title}
              <Text style={{ color: theme.textSecondary }}>
                {' '}
                · {time(read.at)}
                {counts ? ` · ${counts}` : ''}
              </Text>
            </Text>
            {inputs ? <Text style={[styles.small, { color: theme.textSecondary }]}>{inputs}</Text> : null}
            {read.error ? <Text style={[styles.small, { color: theme.danger }]}>{read.error}</Text> : null}
          </View>,
        );
      }
    }
    return rows;
  }

  const days = aiActivityDays(entries);
  return (
    <>
      <ScreenScrollView
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={formStyles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}>
        <Section
          footer={`Every tool ${appId ? 'this app' : 'an AI app'} called on your finances: what it read, changed and was refused. Kept ${retentionDays} days, also after the app is disconnected.`}>
          <SegmentedControl
            values={['Everything', 'Changes Only']}
            selectedIndex={changesOnly ? 1 : 0}
            onChange={(event) => {
              setChangesOnly(event.nativeEvent.selectedSegmentIndex === 1);
              setOpen(new Set());
            }}
            accessibilityLabel="What to show"
          />
        </Section>
        <LoadState loading={query.isPending} error={query.error && entries.length === 0 ? errorText(query.error) : null} />
        {query.data && entries.length === 0 ? (
          <Text style={[styles.body, { color: theme.textSecondary }]}>
            {changesOnly ? 'No changes' : 'Nothing'} in the last {retentionDays} days.
          </Text>
        ) : null}
        {days.map(({ day, items }) => (
          <Section key={day} title={relativeDay(day, today)} list>
            {items.flatMap((item) => (item.kind === 'change' ? changeRows(item.entry) : readRows(item.entries)))}
          </Section>
        ))}
        {query.hasNextPage ? (
          <FormButton
            label={query.isFetchingNextPage ? 'Loading…' : 'Load Older'}
            onPress={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
          />
        ) : null}
      </ScreenScrollView>
      <Stack.Title>{typeof params.name === 'string' && params.name ? params.name : 'AI Activity'}</Stack.Title>
    </>
  );
}

/** What the app sent, what changed (old and new), why it was refused, and the tool's own name. */
function Details({ entry, currency }: { entry: AiActivityEntry; currency: string }) {
  const theme = useTheme();
  const args = Object.entries(entry.args ?? {});
  return (
    <View style={styles.details}>
      <Text style={[styles.heading, { color: theme.textSecondary }]}>What it sent</Text>
      {args.length === 0 ? <Text style={[styles.small, { color: theme.textSecondary }]}>No inputs.</Text> : null}
      {args.map(([key, value]) => (
        <Text key={key} style={[styles.small, { color: theme.text }]} selectable>
          <Text style={{ color: theme.textSecondary }}>{fieldLabel(key)}: </Text>
          {formatValue(key, value, currency)}
        </Text>
      ))}
      {entry.changes.length > 0 ? (
        <>
          <Text style={[styles.heading, { color: theme.textSecondary }]}>{entry.removed ? 'What it took back' : 'What changed'}</Text>
          {entry.changes.map((c) => (
            <Text key={c.field} style={[styles.small, { color: theme.text }]} selectable>
              <Text style={{ color: theme.textSecondary }}>{fieldLabel(c.field)}: </Text>
              {entry.removed
                ? formatValue(c.field, c.before, currency)
                : `${formatValue(c.field, c.before, currency)} → ${formatValue(c.field, c.after, currency)}`}
            </Text>
          ))}
        </>
      ) : null}
      {entry.error ? (
        <Text style={[styles.small, { color: theme.danger }]} selectable>
          {entry.error}
        </Text>
      ) : null}
      <Text style={[styles.small, { color: theme.textSecondary }]}>
        Tool {entry.tool} · {entry.durationMs} ms
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 2, paddingVertical: Spacing.one },
  headline: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' },
  title: { fontSize: 17, fontWeight: '600' },
  body: { fontSize: 15, lineHeight: 20 },
  small: { fontSize: 13, lineHeight: 18 },
  heading: { fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: Spacing.one },
  badge: { fontSize: 12, fontWeight: '600', borderWidth: StyleSheet.hairlineWidth, borderRadius: 4, paddingHorizontal: 4 },
  details: { gap: 2, paddingVertical: Spacing.one },
});
