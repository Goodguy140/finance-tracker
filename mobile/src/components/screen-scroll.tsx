import type { ComponentProps, ReactNode } from 'react';
import { ScrollView, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { ScrollView as GestureScrollView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useScreenPadding } from '@/hooks/use-screen-padding';
import { READABLE_WIDTH } from '@/utils/screen-layout';

type Extra = {
  /** How wide the content may grow before it is centred (`READABLE_WIDTH` unless the screen lays out its own columns). */
  maxContentWidth?: number;
};

/** What every screen scroll view takes across: the insets and margins of `useScreenPadding`. */
function useScreenScroll(maxContentWidth: number, contentContainerStyle: StyleProp<ViewStyle>) {
  const pad = useScreenPadding(maxContentWidth);
  return {
    contentInsetAdjustmentBehavior: 'automatic' as const,
    contentContainerStyle: [contentContainerStyle, { paddingLeft: pad.left, paddingRight: pad.right }],
  };
}

/**
 * A screen's scrolling content. Under the navigation bar it scrolls as before (insets top and
 * bottom), and across it keeps clear of whatever iOS puts along either side, such as iPhone Duo's
 * strip of status bar, Dynamic Island and tab bar, with iOS's margin inside that. On a wide screen
 * (the open iPhone Duo) the content stays a readable width, centred. The scroll bar is left to iOS,
 * which already keeps it beside the strip.
 *
 * Use it for every screen's main scroll view in place of `ScrollView`; a list screen reads the same
 * padding from `useScreenPadding`.
 */
export function ScreenScrollView({ maxContentWidth = READABLE_WIDTH, contentContainerStyle, ...props }: ScrollViewProps & Extra) {
  const { contentContainerStyle: padded, ...screen } = useScreenScroll(maxContentWidth, contentContainerStyle);
  return <ScrollView {...screen} {...props} contentContainerStyle={padded} />;
}

/** `ScreenScrollView` on gesture handler's `ScrollView`, for screens of swipe rows (`useSwipeList`). */
export function GestureScreenScrollView({
  maxContentWidth = READABLE_WIDTH,
  contentContainerStyle,
  ...props
}: ComponentProps<typeof GestureScrollView> & Extra) {
  const { contentContainerStyle: padded, ...screen } = useScreenScroll(maxContentWidth, contentContainerStyle);
  return <GestureScrollView {...screen} {...props} contentContainerStyle={padded} />;
}

/**
 * A navigator's `screenLayout` that gives each screen its own safe-area insets and frame, so
 * `useSafeAreaInsets` inside a screen reads that screen's insets (a sheet's own, the side strip on
 * iPhone Duo) rather than the whole window's. The scroll view stays first along the screen's first
 * views, which is how react-native-screens finds it for the navigation bar's large title.
 */
export function screenSafeArea({ children }: { children: ReactNode }) {
  return <SafeAreaProvider>{children}</SafeAreaProvider>;
}
