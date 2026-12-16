import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { errorText, useApiQuery } from '@/api/query';
import type { FinancialScore, Me, NetWorth, Spending, Summary, ZeroBased } from '@/api/types';
import { BudgetLine } from '@/components/budget-line';
import { LoadState } from '@/components/load-state';
import { OutboxBanner } from '@/components/outbox-banner';
import { ScreenScrollView } from '@/components/screen-scroll';
import { Section } from '@/components/section';
import { UndoBar } from '@/components/undo-bar';
import { Spacing } from '@/constants/theme';
import { useMarkInteractive } from '@/hooks/use-mark-interactive';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useScreenPadding } from '@/hooks/use-screen-padding';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/session/session-provider';
import { useHomeLayout } from '@/state/home-layout';
import { GoalsCard } from '@/screens/goals/card';
import { useSpendingOptions } from '@/state/spending-options';
import { canPickPeriod } from '@/utils/period';
import { NET_WORTH_PATH } from '@/utils/accounts';
import { canForecast } from '@/utils/bills-forecast';
import { canShowCalendar } from '@/utils/calendar';
import { GOALS_PATH } from '@/utils/goals';
import { formatDay, relativeDay } from '@/utils/dates';
import type { HomeSectionId } from '@/utils/home-layout';
import { bandTone, INSIGHTS_PATH, SCORE_PATH, scoreChangeText } from '@/utils/insights';
import { formatCents, formatPeriodMonth } from '@/utils/money';
import { hasReports } from '@/utils/reports';
import { HOME_COLUMN_GAP, HOME_MAX_WIDTH, homeColumnCount, READABLE_WIDTH, splitIntoColumns } from '@/utils/screen-layout';
import { canSetSafeToSpendBuffer, safeToSpendBreakdown, safeToSpendBufferLine, safeToSpendLine } from '@/utils/safe-to-spend';
import { zeroBasedBreakdown, zeroBasedLine, zeroBasedOverspent, zeroBasedTone } from '@/utils/zero-based';
import { spendingPath } from '@/utils/spending';
import { updateWidgets } from '@/widgets/update';

import { InsightsPreview, RECENT_PATH, RecentTransactions } from './more-cards';
import { SpendingCharts } from './spending';

/** What the cards that load on their own ask for, so a pull down refreshes the ones on Home. */
const CARD_PATHS: Partial<Record<HomeSectionId, string>> = {
  score: SCORE_PATH,
  'net-worth': NET_WORTH_PATH,
  goals: GOALS_PATH,
  recent: RECENT_PATH,
  insights: INSIGHTS_PATH,
};

/**
 * The month at a glance: safe to spend, what is waiting, spending so far and by category, budgets to
 * watch, the week's bills and pay, and whatever else the person put on Home. Edit (top left) opens
 * Edit Home, where cards are moved, taken off and added.
 */
export function Home() {
  const theme = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const { session } = useSession();
  const [layout] = useHomeLayout(session?.deviceId ?? null);
  const summary = useApiQuery<Summary>('/api/v1/summary');
  useMarkInteractive(summary.data !== undefined);
  // The charts load on their own, so Home never waits for them; a server without the route leaves them out.
  const showCharts = layout.includes('spending');
  const [spendingOptions, setSpendingOptions] = useSpendingOptions(session?.deviceId ?? null);
  const me = useApiQuery<Me>('/api/v1/me').data;
  const periods = canPickPeriod(me);
  const spending = useApiQuery<Spending>(showCharts ? spendingPath(spendingOptions, periods) : null, { keepPrevious: true });
  const calendar = canShowCalendar(me);
  const { refreshing, onRefresh } = usePullToRefresh(() =>
    Promise.all([
      summary.refetch(),
      showCharts ? spending.refetch() : null,
      showCharts
        ? client.refetchQueries({ predicate: (q) => String(q.queryKey[1] ?? '').startsWith('/api/v1/calendar') })
        : null,
      ...layout.map((id) => {
        const path = CARD_PATHS[id];
        return path ? client.refetchQueries({ queryKey: ['api', path] }) : null;
      }),
    ]),
  );
  const data = summary.data;
  const charts = spending.data;
  // Two columns of cards once the screen is wide enough for two phone-width ones (the open iPhone
  // Duo held sideways); otherwise one, at most a readable width.
  const columns = homeColumnCount(useScreenPadding(HOME_MAX_WIDTH).contentWidth);
  // The home screen widgets show what Home last loaded.
  useEffect(() => {
    if (data) updateWidgets(data);
  }, [data]);

  function card(id: HomeSectionId, summaryData: Summary): ReactNode {
    switch (id) {
      case 'safe-to-spend':
        // With zero-based budgeting on, the card shows "To assign" instead, as on the website.
        return summaryData.zeroBased ? (
          <ZeroBasedCard data={summaryData} zeroBased={summaryData.zeroBased} />
        ) : (
          <SafeToSpendCard data={summaryData} bufferHere={canSetSafeToSpendBuffer(me)} />
        );
      case 'waiting':
        return <Waiting data={summaryData} />;
      case 'spending':
        return charts ? (
          <SpendingCharts
            data={charts}
            options={spendingOptions}
            onOptions={setSpendingOptions}
            updating={spending.isPlaceholderData}
            calendar={calendar}
            periods={periods}
          />
        ) : null;
      case 'budgets':
        return <BudgetsCard data={summaryData} />;
      case 'coming-up':
        return <ComingUp data={summaryData} />;
      case 'score':
        return <ScoreRow />;
      case 'net-worth':
        return <NetWorthRow />;
      case 'goals':
        return <GoalsCard />;
      case 'recent':
        return <RecentTransactions currency={summaryData.currency} today={summaryData.today} />;
      case 'insights':
        return <InsightsPreview />;
    }
  }

  return (
    <>
      <ScreenScrollView
        maxContentWidth={columns === 2 ? HOME_MAX_WIDTH : READABLE_WIDTH}
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        <OutboxBanner />
        <LoadState loading={summary.isPending} error={summary.error && !data ? errorText(summary.error) : null} />
        {data && columns === 2 ? (
          <View style={styles.columns}>
            {splitIntoColumns(
              layout.filter((id) => shownOnHome(id, data, !!charts)),
              columns,
            ).map((ids, i) => (
              <View key={i} style={styles.column}>
                {ids.map((id) => (
                  <Fragment key={id}>{card(id, data)}</Fragment>
                ))}
              </View>
            ))}
          </View>
        ) : data ? (
          layout.map((id) => <Fragment key={id}>{card(id, data)}</Fragment>)
        ) : null}
        {data && layout.length === 0 ? (
          <Section>
            <Text style={[styles.muted, { color: theme.textSecondary }]}>Every card is off Home.</Text>
            <Pressable onPress={() => router.push('/home-edit')} accessibilityRole="button" hitSlop={8}>
              <Text style={[styles.link, { color: theme.tint }]}>Add cards</Text>
            </Pressable>
          </Section>
        ) : null}
      </ScreenScrollView>
      <UndoBar />
      <Stack.Title large>Home</Stack.Title>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button accessibilityHint="Move, add or take off the cards on Home" onPress={() => router.push('/home-edit')}>
          Edit
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="Add a transaction" onPress={() => router.push('/add')} />
      </Stack.Toolbar>
    </>
  );
}

/**
 * Whether a card has anything to show, as far as Home knows before drawing it, so two columns are
 * dealt only cards that appear. Cards that load on their own can still turn out empty.
 */
function shownOnHome(id: HomeSectionId, data: Summary, charts: boolean): boolean {
  if (id === 'waiting') return hasWaiting(data);
  if (id === 'spending') return charts;
  return true;
}

function hasWaiting(data: Summary): boolean {
  return data.waiting.bankQueue > 0 || data.waiting.needsReview > 0;
}

function SafeToSpendCard({ data, bufferHere }: { data: Summary; bufferHere: boolean }) {
  const theme = useTheme();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const safe = data.safeToSpend;
  const money = (cents: number) => formatCents(cents, data.currency);
  const bufferLine = safeToSpendBufferLine(safe);
  return (
    <Section title="Safe to spend">
      <View style={styles.hero}>
        <Text
          style={[styles.heroAmount, { color: safe.safeCents < 0 ? theme.danger : theme.positive }]}
          accessibilityLabel={`Safe to spend until month end: ${money(safe.safeCents)}`}>
          {money(safe.safeCents)}
        </Text>
        <Text style={[styles.muted, { color: theme.textSecondary }]}>{safeToSpendLine(safe, data.currency)}</Text>
        {bufferLine ? <Text style={[styles.muted, { color: theme.textSecondary }]}>{bufferLine}</Text> : null}
      </View>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={8}>
        <Text style={[styles.link, { color: theme.tint }]}>{open ? 'Hide how this is worked out' : 'How this is worked out'}</Text>
      </Pressable>
      {open
        ? safeToSpendBreakdown(safe).map((row) => (
            <View key={row.label} style={styles.line}>
              <Text style={[styles.lineLabel, { color: theme.textSecondary }]}>{row.label}</Text>
              <Text style={[styles.lineAmount, { color: row.sign === '+' ? theme.positive : theme.text }]}>
                {row.sign === '+' ? '+' : '−'}
                {money(row.cents)}
              </Text>
            </View>
          ))
        : null}
      {open && bufferHere ? (
        <Pressable
          onPress={() => router.push('/settings/safe-to-spend')}
          accessibilityRole="button"
          accessibilityHint="Opens the bill buffer in Settings"
          hitSlop={8}>
          <Text style={[styles.link, { color: theme.tint }]}>
            {safe.bufferDays ? `Bill buffer: ${safe.bufferDays} day${safe.bufferDays === 1 ? '' : 's'} ›` : 'Set a bill buffer ›'}
          </Text>
        </Pressable>
      ) : null}
    </Section>
  );
}

function ZeroBasedCard({ data, zeroBased }: { data: Summary; zeroBased: ZeroBased }) {
  const theme = useTheme();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const money = (cents: number) => formatCents(cents, data.currency);
  const tone = zeroBasedTone(zeroBased);
  const overspent = zeroBasedOverspent(zeroBased, data.currency);
  return (
    <Section title="To assign this month">
      <View style={styles.hero}>
        <Text
          style={[styles.heroAmount, { color: tone === 'danger' ? theme.danger : tone === 'positive' ? theme.positive : theme.text }]}
          accessibilityLabel={`To assign this month: ${money(zeroBased.toAssignCents)}`}>
          {money(zeroBased.toAssignCents)}
        </Text>
        <Text style={[styles.muted, { color: theme.textSecondary }]}>{zeroBasedLine(zeroBased, data.currency)}</Text>
      </View>
      {overspent ? (
        <>
          <Text style={[styles.muted, { color: theme.danger }]}>{overspent.line}</Text>
          {overspent.rows.map((row) => (
            <Pressable
              key={row.categoryId}
              onPress={() => router.push({ pathname: '/budget-cover', params: { categoryId: row.categoryId } })}
              accessibilityRole="button"
              accessibilityLabel={`${row.categoryName}, ${money(row.overCents)} over`}
              accessibilityHint="Move money in from another budget"
              style={styles.line}>
              <Text style={[styles.lineLabel, { color: theme.text, flexShrink: 1 }]} numberOfLines={1}>
                {row.categoryName}
              </Text>
              <Text style={[styles.lineAmount, { color: theme.danger }]}>{money(row.overCents)} ›</Text>
            </Pressable>
          ))}
        </>
      ) : null}
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={8}>
        <Text style={[styles.link, { color: theme.tint }]}>{open ? 'Hide how this is worked out' : 'How this is worked out'}</Text>
      </Pressable>
      {open
        ? zeroBasedBreakdown(zeroBased).map((row) => (
            <View key={row.label} style={styles.line}>
              <Text style={[styles.lineLabel, { color: theme.textSecondary }]}>{row.label}</Text>
              <Text style={[styles.lineAmount, { color: row.sign === '+' ? theme.positive : theme.text }]}>
                {row.sign === '+' ? '+' : '−'}
                {money(row.cents)}
              </Text>
            </View>
          ))
        : null}
      {open ? (
        <Pressable
          onPress={() => router.push('/settings/safe-to-spend')}
          accessibilityRole="button"
          accessibilityHint="Opens Safe to spend in Settings, where zero-based budgeting is switched off"
          hitSlop={8}>
          <Text style={[styles.link, { color: theme.tint }]}>Zero-based budgeting: on ›</Text>
        </Pressable>
      ) : null}
    </Section>
  );
}

function Waiting({ data }: { data: Summary }) {
  const theme = useTheme();
  const router = useRouter();
  const { bankQueue, needsReview } = data.waiting;
  if (!hasWaiting(data)) return null;
  const rows = [
    bankQueue > 0
      ? {
          text: `${bankQueue} bank transaction${bankQueue === 1 ? '' : 's'} to review`,
          hint: 'Opens the Review tab',
          onPress: () => router.navigate('/review'),
        }
      : null,
    needsReview > 0
      ? {
          text: `${needsReview} ${needsReview === 1 ? 'entry needs' : 'entries need'} a look`,
          hint: 'Shows them in Transactions',
          onPress: () => router.navigate({ pathname: '/transactions', params: { review: '1' } }),
        }
      : null,
  ].filter((row) => row !== null);
  return (
    <Section title="Waiting for you">
      {rows.map((row) => (
        <Pressable key={row.text} onPress={row.onPress} accessibilityRole="button" accessibilityHint={row.hint} style={styles.line}>
          <Text style={[styles.rowText, { color: theme.text }]}>{row.text}</Text>
          <Text style={[styles.chevron, { color: theme.textSecondary }]}>›</Text>
        </Pressable>
      ))}
    </Section>
  );
}

function BudgetsCard({ data }: { data: Summary }) {
  const theme = useTheme();
  const router = useRouter();
  const { budgets } = data;
  return (
    <Section title={`Budgets · ${formatPeriodMonth(data.month)}`}>
      {budgets.count === 0 ? (
        <Text style={[styles.muted, { color: theme.textSecondary }]}>
          No budgets yet. Set them on the website under Settings → Categories.
        </Text>
      ) : (
        <>
          <BudgetLine
            name="All budgets"
            spentCents={budgets.totalSpentCents}
            limitCents={budgets.totalLimitCents}
            currency={data.currency}
            bold
          />
          {budgets.watch.map((row) => (
            <BudgetLine
              key={row.categoryId}
              name={row.categoryName}
              spentCents={row.spentCents}
              limitCents={row.limitCents}
              currency={data.currency}
            />
          ))}
          {budgets.watch.length === 0 ? (
            <Text style={[styles.muted, { color: theme.textSecondary }]}>Every budget is under 80% used.</Text>
          ) : null}
          <Pressable onPress={() => router.navigate('/budgets')} accessibilityRole="button" hitSlop={8}>
            <Text style={[styles.link, { color: theme.tint }]}>See every budget</Text>
          </Pressable>
        </>
      )}
    </Section>
  );
}

function ComingUp({ data }: { data: Summary }) {
  const theme = useTheme();
  const router = useRouter();
  const { upcoming } = data;
  const forecast = canForecast(useApiQuery<Me>('/api/v1/me').data);
  const money = (cents: number) => formatCents(cents, data.currency);
  const totals = [
    upcoming.billsCents > 0 ? `Bills ${money(upcoming.billsCents)}` : null,
    upcoming.incomeCents > 0 ? `Pay ${money(upcoming.incomeCents)}` : null,
  ].filter(Boolean);
  return (
    <Section title={`Next ${upcoming.days} days`} footer={totals.length ? totals.join(' · ') : null}>
      {upcoming.items.length === 0 ? (
        <Text style={[styles.muted, { color: theme.textSecondary }]}>Nothing due in the next {upcoming.days} days.</Text>
      ) : (
        upcoming.items.map((item, index) => {
          const income = item.type === 'income';
          const when = item.overdue ? `Overdue since ${formatDay(item.date)}` : relativeDay(item.date, data.today);
          return (
            <View key={`${item.date}-${item.name}-${index}`} style={styles.upcoming}>
              <View style={styles.upcomingText}>
                <Text style={[styles.rowText, { color: theme.text }]} numberOfLines={1}>
                  {item.name}
                  {item.planned ? ' (planned)' : ''}
                </Text>
                <Text style={[styles.small, { color: item.overdue ? theme.warning : theme.textSecondary }]}>{when}</Text>
              </View>
              <Text style={[styles.lineAmount, { color: income ? theme.positive : theme.text }]}>
                {income ? '+' : ''}
                {money(item.amountCents)}
              </Text>
            </View>
          );
        })
      )}
      <Pressable onPress={() => router.push('/bills')} accessibilityRole="button" hitSlop={8}>
        <Text style={[styles.link, { color: theme.tint }]}>Post or skip bills and pay</Text>
      </Pressable>
      {forecast ? (
        <Pressable onPress={() => router.push('/upcoming')} accessibilityRole="button" hitSlop={8}>
          <Text style={[styles.link, { color: theme.tint }]}>See the next 30, 60 or 90 days</Text>
        </Pressable>
      ) : null}
    </Section>
  );
}

/** The financial score in one line, with the way to Insights. Loads on its own, so Home never waits for it. */
function ScoreRow() {
  const theme = useTheme();
  const router = useRouter();
  const score = useApiQuery<FinancialScore>(SCORE_PATH).data;
  if (!score) return null;
  return (
    <Section title="Financial score">
      {score.status === 'scored' ? (
        <View style={styles.hero} accessible accessibilityLabel={`${score.score} out of 100, ${score.band}. ${scoreChangeText(score) ?? ''}`}>
          <Text style={[styles.scoreLine, { color: theme[bandTone(score.band)] }]}>
            <Text style={styles.scoreNumber}>{score.score}</Text> {score.band}
          </Text>
          {score.change ? <Text style={[styles.small, { color: theme.textSecondary }]}>{scoreChangeText(score)}</Text> : null}
        </View>
      ) : (
        <Text style={[styles.muted, { color: theme.textSecondary }]}>{score.reason}</Text>
      )}
      <Pressable onPress={() => router.push('/insights')} accessibilityRole="button" hitSlop={8}>
        <Text style={[styles.link, { color: theme.tint }]}>See insights and where to improve</Text>
      </Pressable>
    </Section>
  );
}

/** Net worth, with the way to every account and its register. Loads on its own, as the score does. */
function NetWorthRow() {
  const theme = useTheme();
  const router = useRouter();
  const worth = useApiQuery<NetWorth>(NET_WORTH_PATH).data;
  const reports = hasReports(useApiQuery<Me>('/api/v1/me').data);
  if (!worth) return null;
  return (
    <Section title="Net worth">
      {worth.accounts.some((a) => a.balance) ? (
        <Text
          style={[styles.scoreNumber, { color: worth.netCents < 0 ? theme.danger : theme.text }]}
          accessibilityLabel={`Net worth ${formatCents(worth.netCents, worth.currency)}`}>
          {formatCents(worth.netCents, worth.currency)}
        </Text>
      ) : (
        <Text style={[styles.muted, { color: theme.textSecondary }]}>No account balances yet. Open an account to add one.</Text>
      )}
      <Pressable onPress={() => router.push('/accounts')} accessibilityRole="button" hitSlop={8}>
        <Text style={[styles.link, { color: theme.tint }]}>See accounts and their registers</Text>
      </Pressable>
      {reports ? (
        <Pressable onPress={() => router.push('/reports')} accessibilityRole="button" hitSlop={8}>
          <Text style={[styles.link, { color: theme.tint }]}>See reports: income, spending and where it’s heading</Text>
        </Pressable>
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  content: { padding: Spacing.three, gap: Spacing.four, paddingBottom: Spacing.five },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: HOME_COLUMN_GAP },
  column: { flex: 1, minWidth: 0, gap: Spacing.four },
  hero: { gap: Spacing.one },
  heroAmount: { fontSize: 40, fontWeight: '700', fontVariant: ['tabular-nums'] },
  muted: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 13 },
  link: { fontSize: 15, fontWeight: '600' },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
  lineLabel: { fontSize: 15 },
  lineAmount: { fontSize: 15, fontVariant: ['tabular-nums'] },
  rowText: { fontSize: 17, flexShrink: 1 },
  chevron: { fontSize: 22 },
  scoreLine: { fontSize: 20, fontWeight: '600' },
  scoreNumber: { fontSize: 32, fontWeight: '700', fontVariant: ['tabular-nums'] },
  upcoming: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
  upcomingText: { flexShrink: 1, gap: 2 },
});
