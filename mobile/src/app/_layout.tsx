import { Observe, ObserveRoot } from 'expo-observe';
import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import { Stack } from 'expo-router/stack';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { useOutboxSender } from '@/api/outbox-sender';
import { QueryProvider } from '@/api/query';
import { CrashScreen } from '@/components/crash-screen';
import { screenSafeArea } from '@/components/screen-scroll';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useSharedReceipts } from '@/launch/shared-receipts';
import { SiriAdds } from '@/launch/siri-adds';
import { useAlertRegistration, useAlertTaps } from '@/notifications/alerts';
import { AppLockProvider, useAppLock } from '@/session/app-lock';
import { SessionProvider, useSession } from '@/session/session-provider';

/**
 * Route and query params that carry the person's own data: a title, an amount, a name, a merchant,
 * a receipt's file. Expo Observe's per-screen timings leave these out, and the screen's address with
 * them, so what reaches Expo is the route's pattern and plain ids. A new param like these goes here.
 */
const PRIVATE_ROUTE_PARAMS = ['title', 'amount', 'cents', 'name', 'accountName', 'key', 'prefill', 'receiptUri', 'receiptName'];

// Expo Observe (README → Expo Observe): start-up and per-screen timings, and errors, from release
// builds. At the top of the root layout because the Expo Router integration must be on before any
// screen mounts; one call holds every option, since a later call would replace them all.
Observe.configure({
  integrations: { 'expo-router': { filteredParams: PRIVATE_ROUTE_PARAMS } },
});

// Kept up until the Keychain has been read, so a signed-in person never sees the sign-in screen
// flash, nor a locked app show before its lock screen.
SplashScreen.preventAutoHideAsync();

function RootStack() {
  const { session } = useSession();
  const lock = useAppLock();
  const ready = session !== undefined && (session === null || lock.enabled !== undefined);
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);
  useAlertRegistration(session);
  // Waiting adds go out even while the app is locked: sending them shows nothing.
  useOutboxSender(session);
  const open = ready && session !== null && !lock.locked;
  useAlertTaps(open);
  useSharedReceipts(open);
  if (!ready) return null;
  const signedIn = session !== null;
  // Locking takes every signed-in screen away, sheets included, rather than covering them.
  const locked = signedIn && lock.locked;
  return (
    <>
      {open ? <SiriAdds /> : null}
      {/* Each screen, sheets included, reads its own safe-area insets: a sheet's, or iPhone Duo's side strip. */}
      <Stack screenLayout={screenSafeArea}>
        <Stack.Protected guard={locked}>
          <Stack.Screen name="locked" options={{ headerShown: false, animation: 'none' }} />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && !locked}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="add" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="receipt/[id]" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="outbox" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="home-edit" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="balance" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="plan" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="recurring-rule" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="budget" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="budget-cover" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="transaction-rule" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="goal" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="investment" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="account-edit" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="category-edit" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="budget-suggestions" options={{ presentation: 'modal', headerShadowVisible: false }} />
          <Stack.Screen name="share" options={{ presentation: 'modal', headerShadowVisible: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    // Times the first render, and catches an error a screen throws while drawing: Observe records it
    // and the crash screen offers to try again, where the app would otherwise close.
    <ObserveRoot errorBoundaryFallback={(props) => <CrashScreen {...props} />}>
      {/* Swipeable rows (the Review list) need gesture handling from the root. */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
          <SessionProvider>
            <QueryProvider>
              <AppLockProvider>
                <RootStack />
              </AppLockProvider>
            </QueryProvider>
          </SessionProvider>
        </ThemeProvider>
      </GestureHandlerRootView>
    </ObserveRoot>
  );
}
