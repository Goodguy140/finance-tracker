import { useObserve } from 'expo-observe';
import { useEffect } from 'react';

/**
 * Tells Expo Observe the screen is ready to use once `ready` is true: when the data it opens with has
 * arrived, or straight away for a screen that waits on nothing. That moment is the screen's time to
 * interactive, and the first one in a launch is the app's. Observe keeps only the first call per
 * screen, so calling again on a later render is harmless.
 *
 * Call it in the screen's own component or one inside it, never in a layout: the Expo Router
 * integration (`src/app/_layout.tsx`) reads which route it is from there.
 */
export function useMarkInteractive(ready = true) {
  const { markInteractive } = useObserve();
  useEffect(() => {
    if (ready) void markInteractive();
  }, [ready, markInteractive]);
}
