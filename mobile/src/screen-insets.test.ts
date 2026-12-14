import { describe, expect, it } from 'vitest';

import rootLayout from './app/_layout.tsx?raw';
import tabStack from './components/tab-stack.tsx?raw';

// On iPhone Duo, iOS puts the status bar, Dynamic Island and tab bar in a strip down one side: a
// left or right safe-area inset that a scroll view does not apply on its own. These keep every
// screen on the pieces that do (src/components/screen-scroll.tsx), including screens added later.
const sources = import.meta.glob(['./screens/**/*.tsx', './app/**/*.tsx', './components/**/*.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('screen insets', () => {
  it('found the screens to check', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
  });

  it('pads every screen scroll view past the side strip', () => {
    // A scroll view that sets its own content insets is a screen's main one; outside
    // ScreenScrollView it must apply the screen's padding itself, as Transactions' list does.
    const unpadded = Object.entries(sources)
      .filter(([path]) => !path.endsWith('/components/screen-scroll.tsx'))
      .filter(([, text]) => text.includes('contentInsetAdjustmentBehavior') && !text.includes('useScreenPadding('))
      .map(([path]) => path);
    expect(unpadded).toEqual([]);
  });

  it('gives each screen, sheets included, its own safe-area insets', () => {
    expect(rootLayout).toContain('<Stack screenLayout={screenSafeArea}>');
    expect(tabStack).toContain('screenLayout={screenSafeArea}');
  });
});
