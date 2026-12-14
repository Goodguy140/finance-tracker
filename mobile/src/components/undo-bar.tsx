import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { apiRequest } from '@/api/client';
import { Radius, Spacing } from '@/constants/theme';
import { useScreenPadding } from '@/hooks/use-screen-padding';
import { useTheme } from '@/hooks/use-theme';
import { useSession } from '@/session/session-provider';
import { clearUndo, undoOfferId, useUndoOffer, type UndoOffer } from '@/state/undo-offer';

/** How long the bar stays; the server keeps a deleted entry for 15 minutes. */
const SHOW_MS = 8_000;

/**
 * "Deleted Lunch · Undo" or "Added Lunch · Undo", floating over the screen for a few seconds.
 *
 * The insets are the screen's own (`screenSafeArea`), so the bar sits above the tab bar when it is
 * along the bottom, and clear of it when iPhone Duo puts it down the side; across, it lines up with
 * the screen's content.
 */
export function UndoBar() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const pad = useScreenPadding();
  const { session } = useSession();
  const client = useQueryClient();
  const offer = useUndoOffer();
  // Tied to the offer it is about, so a newer offer never shows an older failure.
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const undo = useMutation({
    mutationFn: async (o: UndoOffer) => {
      if (!session) throw new Error('Not signed in.');
      // A delete is put back from its undo record; an add is simply deleted again.
      if (o.kind === 'added') return apiRequest(session, 'DELETE', `/api/v1/transactions/${encodeURIComponent(o.transactionId)}`);
      const undoIds = o.kind === 'deleted' ? [o.undoId] : o.undoIds;
      // One at a time, so a refusal (one already put back) still leaves the rest put back first.
      let failure: unknown = null;
      for (const undoId of undoIds) {
        try {
          await apiRequest(session, 'POST', `/api/v1/undo/${encodeURIComponent(undoId)}`);
        } catch (err) {
          failure ??= err;
        }
      }
      if (failure) throw failure;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['api'] }),
  });

  useEffect(() => {
    if (!offer) return;
    const timer = setTimeout(() => clearUndo(undoOfferId(offer)), Math.max(0, SHOW_MS - (Date.now() - offer.offeredAt)));
    return () => clearTimeout(timer);
  }, [offer]);

  if (!offer) return null;
  const id = undoOfferId(offer);
  const run = () => {
    setError(null);
    undo.mutate(offer, {
      onSuccess: () => clearUndo(id),
      onError: (err) => setError({ id, message: err instanceof Error ? err.message : 'Could not undo.' }),
    });
  };
  return (
    <View
      style={[styles.bar, { bottom: insets.bottom + Spacing.three, left: pad.left, right: pad.right, backgroundColor: theme.text }]}
      accessibilityLiveRegion="polite">
      <Text style={[styles.text, { color: theme.background }]} numberOfLines={2}>
        {error?.id === id ? error.message : `${offer.kind === 'added' ? 'Added' : 'Deleted'} ${offer.label}`}
      </Text>
      <Pressable onPress={run} disabled={undo.isPending} accessibilityRole="button" hitSlop={8}>
        <Text style={[styles.action, { color: theme.background, opacity: undo.isPending ? 0.5 : 1 }]}>Undo</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    borderRadius: Radius,
  },
  text: { flex: 1, fontSize: 15 },
  action: { fontSize: 15, fontWeight: '700' },
});
