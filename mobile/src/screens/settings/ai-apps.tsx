import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { useRouter } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { useState } from 'react';
import { Alert, RefreshControl, Share, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { useApiMutation } from '@/api/mutations';
import { errorText, useApiQuery } from '@/api/query';
import type { Me } from '@/api/types';
import { FormButton, FormField, formStyles } from '@/components/form';
import { ListRow } from '@/components/list-row';
import { LoadState } from '@/components/load-state';
import { ScreenScrollView } from '@/components/screen-scroll';
import { Section } from '@/components/section';
import { Spacing } from '@/constants/theme';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useTheme } from '@/hooks/use-theme';
import { passkeysAvailable } from '@/session/passkeys';
import { useSession } from '@/session/session-provider';
import { HOME_SERVER } from '@/session/sign-in-with-server';
import { proveItsYou, type Proof } from '@/session/step-up';
import {
  AI_PATH,
  confirmMethod,
  connectionLine,
  switchWarning,
  tidyTokenName,
  TOKEN_EXPIRY_CHOICES,
  tokenLine,
  type AiConnection,
  type AiToken,
  type AppAi,
  type CreatedAiToken,
  type TokenExpiry,
} from '@/utils/ai-apps';
import { canSeeAiActivity } from '@/utils/ai-activity';
import { isHomeServer } from '@/utils/home-server';
import { tidyCode } from '@/utils/passkey-add';

function setError(message: string) {
  Alert.alert('That didn’t work', message);
}

/** Asks for the six digits from the authenticator app in an iOS dialog; null when cancelled. */
function askForCode(): Promise<string | null> {
  return new Promise((resolve) => {
    Alert.prompt(
      'Confirm it’s you',
      'Enter the code from your authenticator app.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        { text: 'Confirm', onPress: (raw?: string) => resolve(tidyCode(raw ?? '') ?? '') },
      ],
      'plain-text',
      '',
      'number-pad',
    );
  });
}

/**
 * Settings → AI Apps: what the website shows under Security → Connected AI apps, the Claude Code
 * tokens from Developer and, for a server admin, Integrations → AI apps. Taking access away asks
 * only "are you sure"; giving it (letting an app make changes, a new token, the server's switch)
 * also asks Face ID or an authenticator code, which the server checks again.
 */
export function AiAppsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { session } = useSession();
  const query = useApiQuery<AppAi>(AI_PATH);
  // What each app did, on a server that keeps the AI activity log.
  const activity = canSeeAiActivity(useApiQuery<Me>('/api/v1/me').data);
  const openActivity = (app?: { id: string; name: string }) =>
    router.push(app ? { pathname: '/settings/ai-activity', params: { app: app.id, name: app.name } } : '/settings/ai-activity');
  const { refreshing, onRefresh } = usePullToRefresh(query.refetch);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedAiToken | null>(null);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('Claude Code');
  const [canChange, setCanChange] = useState(false);
  const [expires, setExpires] = useState<TokenExpiry>('90');

  const disconnect = useApiMutation<string, { ok: true }>('DELETE', (id) => `${AI_PATH}/connections/${id}`);
  const changes = useApiMutation<{ id: string; canChange: boolean; proof?: Proof }, { canChange: boolean }>(
    'PATCH',
    (v) => `${AI_PATH}/connections/${v.id}`,
    (v) => ({ canChange: v.canChange, ...v.proof }),
  );
  const makeToken = useApiMutation<Record<string, unknown>, CreatedAiToken>('POST', () => `${AI_PATH}/tokens`, (body) => body);
  const revoke = useApiMutation<string, { ok: true }>('DELETE', (id) => `${AI_PATH}/tokens/${id}`);
  const serverSwitch = useApiMutation<{ enabled: boolean; proof: Proof }, { enabled: boolean; ended: number }>(
    'PUT',
    () => `${AI_PATH}/server`,
    (v) => ({ enabled: v.enabled, ...v.proof }),
  );

  const data = query.data;
  const confirm = data
    ? confirmMethod({ nativeReady: passkeysAvailable(), homeServer: !!session && isHomeServer(session.origin, HOME_SERVER), data })
    : null;

  /** Runs one change, showing the server's reason in a dialog if it says no (the screen is long). */
  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  /** Face ID or a code, as this phone can; null (with the reason shown) when it can't or the person stopped. */
  async function prove(): Promise<Proof | null> {
    if (!session || !confirm) return null;
    if (!confirm.ok) {
      setError(confirm.reason);
      return null;
    }
    const proved = await proveItsYou(session, confirm.method, askForCode);
    if (proved.status === 'cancelled') return null;
    if (proved.status === 'failed') {
      setError(proved.error);
      return null;
    }
    if ('code' in proved.proof && !proved.proof.code) {
      setError('Enter the six digits from your authenticator app.');
      return null;
    }
    return proved.proof;
  }

  function confirmDisconnect(c: AiConnection) {
    Alert.alert(`Disconnect ${c.name}?`, `${c.name} stops reading your finances at once. To use it again, connect it again from ${c.name}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: () =>
          void run(async () => {
            await disconnect.mutateAsync(c.id);
          }),
      },
    ]);
  }

  function setChanges(c: AiConnection, allow: boolean) {
    void run(async () => {
      // Stopping changes only takes access away; allowing them asks it's you.
      if (!allow) {
        await changes.mutateAsync({ id: c.id, canChange: false });
        return;
      }
      const proof = await prove();
      if (proof) await changes.mutateAsync({ id: c.id, canChange: true, proof });
    });
  }

  function confirmRevoke(t: AiToken) {
    Alert.alert(`Revoke “${t.name}”?`, 'Claude Code stops working with this token at once. Make a new one to use it again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Revoke',
        style: 'destructive',
        onPress: () =>
          void run(async () => {
            await revoke.mutateAsync(t.id);
          }),
      },
    ]);
  }

  function createToken() {
    const tidy = tidyTokenName(name);
    if (!tidy) return setError('Give the token a name.');
    void run(async () => {
      const proof = await prove();
      if (!proof) return;
      const made = await makeToken.mutateAsync({ name: tidy, canChange, expiresInDays: expires, ...proof });
      setCreated(made);
      setMaking(false);
    });
  }

  function askSwitch(on: boolean, connections: number) {
    const warning = switchWarning(on, connections);
    Alert.alert(warning.title, warning.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: warning.confirm,
        style: on ? 'default' : 'destructive',
        onPress: () =>
          void run(async () => {
            const proof = await prove();
            if (!proof) return;
            await serverSwitch.mutateAsync({ enabled: on, proof });
          }),
      },
    ]);
  }

  return (
    <>
      <ScreenScrollView
        keyboardShouldPersistTaps="handled"
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={formStyles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}>
        <LoadState loading={query.isPending} error={query.error && !data ? errorText(query.error) : null} />
        {data ? (
          <>
            {data.admin ? (
              <Section
                title="This server"
                list
                footer={
                  data.admin.pinned
                    ? 'MCP_CONNECTORS on the server decides this, so it is switched there.'
                    : data.admin.enabled
                      ? `On: each person can let Claude read their own finances, and make small changes that never delete if they allow it. ${data.admin.connections === 1 ? '1 connection' : `${data.admin.connections} connections`} across all accounts.`
                      : 'Off: no AI app can connect to this server.'
                }>
                <FormField label="AI Apps">
                  <Switch
                    value={data.admin.enabled}
                    disabled={busy || data.admin.pinned}
                    onValueChange={(on) => askSwitch(on, data.admin!.connections)}
                    accessibilityLabel="Let people connect AI apps such as Claude"
                  />
                </FormField>
              </Section>
            ) : null}

            {activity ? (
              <Section list footer="What AI apps read and changed in your finances, and what they were refused.">
                <ListRow label="AI Activity" onPress={() => openActivity()} />
              </Section>
            ) : null}

            {data.connections.length === 0 ? (
              <Section
                title="Connected apps"
                list
                footer={
                  data.enabled
                    ? 'To connect Claude, add the connector address in Claude: Customize → Connectors → Add custom connector.'
                    : 'A server admin has not turned AI apps on for this server.'
                }>
                <Text style={[styles.muted, { color: theme.textSecondary }]}>No AI apps are connected.</Text>
                {data.enabled ? shareAddressRow(data.connectorUrl) : null}
              </Section>
            ) : data.enabled ? (
              <Section title="Connected apps" list>
                {shareAddressRow(data.connectorUrl)}
              </Section>
            ) : null}

            {data.connections.map((c, i) => (
              <Section
                key={c.id}
                list
                footer={
                  i === data.connections.length - 1
                    ? `Stop changes and the app can only read, from its next request. A connection not used for ${data.idleDays} days ends on its own.`
                    : null
                }>
                <ListRow label={`${c.name} · ${c.host}`} subtitle={connectionLine(c)} />
                {activity ? <ListRow label="Activity" onPress={() => openActivity({ id: c.id, name: c.name })} /> : null}
                <FormField label="Allow Changes">
                  <Switch
                    value={c.canChange}
                    disabled={busy}
                    onValueChange={(allow) => setChanges(c, allow)}
                    accessibilityLabel={`Let ${c.name} make changes`}
                  />
                </FormField>
                <ListRow label="Disconnect" kind="destructive" onPress={() => confirmDisconnect(c)} disabled={busy} />
              </Section>
            ))}

            <Section
              title="Claude Code tokens"
              list
              footer="A token lets Claude Code on a computer use the connector without signing in there. Other API tokens are on the website, in Settings → Developer.">
              {data.tokens.length === 0 && !created ? (
                <Text style={[styles.muted, { color: theme.textSecondary }]}>None yet.</Text>
              ) : null}
              {making ? null : <ListRow label="New Token…" kind="action" onPress={() => setMaking(true)} disabled={busy} />}
            </Section>

            {making ? (
              <Section
                title="New token"
                footer={
                  confirm && !confirm.ok
                    ? confirm.reason
                    : confirm?.ok && confirm.method === 'code'
                      ? 'Creating it asks for a code from your authenticator app.'
                      : 'Creating it asks Face ID to confirm it’s you.'
                }>
                <FormField label="Name">
                  <TextInput
                    value={name}
                    onChangeText={setName}
                    maxLength={60}
                    editable={!busy}
                    returnKeyType="done"
                    style={[formStyles.input, { color: theme.text }]}
                    accessibilityLabel="Token name"
                  />
                </FormField>
                <FormField label="Can Make Changes" note={canChange ? 'Reads, and makes small changes one at a time; never deletes.' : 'Reads only.'}>
                  <Switch value={canChange} onValueChange={setCanChange} disabled={busy} accessibilityLabel="Let Claude Code make changes" />
                </FormField>
                <View style={styles.stack}>
                  <Text style={[styles.label, { color: theme.text }]}>Expires</Text>
                  <SegmentedControl
                    values={TOKEN_EXPIRY_CHOICES.map((c) => c.label)}
                    selectedIndex={TOKEN_EXPIRY_CHOICES.findIndex((c) => c.value === expires)}
                    enabled={!busy}
                    onChange={(event) => {
                      const choice = TOKEN_EXPIRY_CHOICES[event.nativeEvent.selectedSegmentIndex];
                      if (choice) setExpires(choice.value);
                    }}
                    accessibilityLabel="When the token expires"
                  />
                </View>
                <FormButton label={busy ? 'Creating…' : 'Create Token'} onPress={createToken} disabled={busy || !confirm?.ok} />
                <FormButton label="Cancel" onPress={() => setMaking(false)} disabled={busy} />
              </Section>
            ) : null}

            {created ? (
              <Section
                title={`“${created.token.name}” is ready`}
                footer={
                  created.enabled
                    ? 'Run the command in a terminal on your computer. Share it and pick Copy to paste it on a Mac nearby.'
                    : 'AI apps are turned off on this server, so the token won’t work until a server admin turns them on.'
                }>
                <Text style={[styles.strong, { color: theme.text }]}>Copy it now. For your security it won’t be shown again.</Text>
                <Text selectable style={[styles.code, { color: theme.text, borderColor: theme.border }]}>
                  {created.command}
                </Text>
                <FormButton label="Share Command" onPress={() => void Share.share({ message: created.command })} />
                <FormButton label="Share Token Only" onPress={() => void Share.share({ message: created.secret })} />
                <FormButton label="Done" onPress={() => setCreated(null)} />
              </Section>
            ) : null}

            {data.tokens.map((t) => (
              <Section key={t.id} list>
                <ListRow label={t.name} subtitle={tokenLine(t)} />
                {activity ? <ListRow label="Activity" onPress={() => openActivity({ id: t.id, name: t.name })} /> : null}
                <ListRow label="Revoke Token" kind="destructive" onPress={() => confirmRevoke(t)} disabled={busy} />
              </Section>
            ))}
          </>
        ) : null}
      </ScreenScrollView>
      <Stack.Title>AI Apps</Stack.Title>
    </>
  );
}

/** A row, not a component: `<Section list>` lays out its `ListRow` children itself. */
function shareAddressRow(url: string) {
  return (
    <ListRow
      label="Share Connector Address"
      kind="action"
      onPress={() => void Share.share({ message: url })}
      accessibilityHint="Copy or send the address to paste into Claude"
    />
  );
}

const styles = StyleSheet.create({
  muted: { fontSize: 15, lineHeight: 21 },
  strong: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  label: { fontSize: 17 },
  stack: { gap: Spacing.two },
  code: {
    fontFamily: 'Menlo',
    fontSize: 13,
    lineHeight: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: Spacing.two,
  },
});
