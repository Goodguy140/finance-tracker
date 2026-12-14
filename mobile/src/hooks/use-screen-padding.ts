import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

import { READABLE_WIDTH, screenPadding, type ScreenPadding } from '@/utils/screen-layout';

/**
 * The horizontal padding for this screen's content (`screenPadding`), from the screen's own frame and
 * insets: every screen sits in its own `SafeAreaProvider` (`screenSafeArea`), so a sheet, Split View
 * and the closed and open iPhone Duo each read what they actually have, side strip included.
 * `indicatorInsets` moves a scroll bar out from under the strip too.
 */
export function useScreenPadding(
  maxContentWidth: number = READABLE_WIDTH,
): ScreenPadding & { indicatorInsets: { left: number; right: number } } {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  return {
    ...screenPadding(frame.width, insets, maxContentWidth),
    indicatorInsets: { left: insets.left, right: insets.right },
  };
}
