import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

import { READABLE_WIDTH, screenPadding, type ScreenPadding } from '@/utils/screen-layout';

/**
 * The horizontal padding for this screen's content (`screenPadding`), from the screen's own frame and
 * insets: every screen sits in its own `SafeAreaProvider` (`screenSafeArea`), so a sheet, Split View
 * and the closed and open iPhone Duo each read what they actually have, side strip included.
 *
 * Only content takes it. iOS already keeps a scroll bar clear of the side strip (it adds the safe
 * area to the scroll indicator insets itself), so adding the inset there too put the bar twice as
 * far in, partway across the content.
 */
export function useScreenPadding(maxContentWidth: number = READABLE_WIDTH): ScreenPadding {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  return screenPadding(frame.width, insets, maxContentWidth);
}
