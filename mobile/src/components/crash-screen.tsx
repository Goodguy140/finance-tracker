import type { ObserveErrorBoundaryFallbackProps } from 'expo-observe';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * Shown in place of the whole app when a screen throws while drawing (`ObserveRoot` in
 * `src/app/_layout.tsx`), instead of the app closing. Expo Observe records the error with the
 * component that threw. It sits outside every provider, so it uses none: no safe area, no session.
 */
export function CrashScreen({ resetError }: ObserveErrorBoundaryFallbackProps) {
  const theme = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <Text style={[styles.title, { color: theme.text }]}>Something went wrong</Text>
      <Text style={[styles.body, { color: theme.textSecondary }]}>Finances hit a problem showing this screen.</Text>
      <Pressable
        onPress={resetError}
        accessibilityRole="button"
        style={({ pressed }) => [styles.button, { backgroundColor: theme.tint, opacity: pressed ? 0.8 : 1 }]}>
        <Text style={[styles.buttonText, { color: theme.onTint }]}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.four, padding: Spacing.five },
  title: { fontSize: 22, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 16, lineHeight: 22, textAlign: 'center' },
  button: { borderRadius: Radius, paddingVertical: 14, paddingHorizontal: Spacing.five },
  buttonText: { fontSize: 17, fontWeight: '600' },
});
