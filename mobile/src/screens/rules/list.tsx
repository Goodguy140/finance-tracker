import { useRouter } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { RefreshControl, StyleSheet, Text } from 'react-native';

import { errorText, useApiQuery } from '@/api/query';
import type { RuleList } from '@/api/types';
import { ListRow } from '@/components/list-row';
import { LoadState } from '@/components/load-state';
import { ScreenScrollView } from '@/components/screen-scroll';
import { Section } from '@/components/section';
import { Spacing } from '@/constants/theme';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useTheme } from '@/hooks/use-theme';
import { RULE_LIST_PATH } from '@/utils/rule-edits';

/**
 * Settings → Rules' list on the phone: every rule in the order they run, described as the website
 * describes it. One opens its sheet to change, turn off, move or delete it.
 */
export function RuleListScreen() {
  const theme = useTheme();
  const router = useRouter();
  const query = useApiQuery<RuleList>(RULE_LIST_PATH);
  const { refreshing, onRefresh } = usePullToRefresh(query.refetch);
  const data = query.data;

  return (
    <>
      <ScreenScrollView
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        <Text style={[styles.intro, { color: theme.textSecondary }]}>
          Rules run top to bottom. Each field is filled by the first matching rule that sets it, except tags: every matching rule
          adds its tag. Rules never change an amount your bank or statement reports.
        </Text>
        <LoadState loading={query.isPending} error={query.error && !data ? errorText(query.error) : null} />
        {data ? (
          <Section list footer={data.rules.length > 0 ? `${data.rules.length} of up to ${data.max} rules.` : null}>
            {data.rules.length === 0 ? (
              <Text style={[styles.body, { color: theme.textSecondary }]}>
                No rules yet. Make one with + or from Suggested Rules, or from an entry with Make a Rule….
              </Text>
            ) : (
              data.rules.map((rule) => (
                <ListRow
                  key={rule.id}
                  label={rule.condition}
                  subtitle={rule.enabled ? rule.actions : `Off · ${rule.actions}`}
                  leading={<Text style={[styles.number, { color: theme.textSecondary }]}>{rule.position}.</Text>}
                  faded={!rule.enabled}
                  onPress={() => router.push({ pathname: '/transaction-rule', params: { id: rule.id } })}
                  accessibilityLabel={`Rule ${rule.position}${rule.enabled ? '' : ', off'}: ${rule.condition}. ${rule.actions}`}
                  accessibilityHint="Change, turn off, move or delete it"
                />
              ))
            )}
          </Section>
        ) : null}
        <Section list>
          <ListRow label="Suggested Rules" onPress={() => router.push('/settings/rules')} />
        </Section>
      </ScreenScrollView>
      <Stack.Title>Rules</Stack.Title>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="New rule" onPress={() => router.push('/transaction-rule')} />
      </Stack.Toolbar>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: Spacing.three, gap: Spacing.four, paddingBottom: Spacing.five },
  intro: { fontSize: 15, lineHeight: 21, marginHorizontal: Spacing.one },
  body: { fontSize: 15, lineHeight: 21 },
  number: { fontSize: 13, fontVariant: ['tabular-nums'], minWidth: 22 },
});
