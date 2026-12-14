import { describe, expect, it } from 'vitest';

import { chartHeight, HOME_MAX_WIDTH, homeColumnCount, READABLE_WIDTH, screenPadding, splitIntoColumns } from './screen-layout';

// iPhone Duo sizes in points: the closed (outer) screen, and the open (inner) one both ways up.
// The side strip of status bar, Dynamic Island and tab bar is about 83 points wide.
const STRIP = 83;

describe('screenPadding', () => {
  it('leaves an ordinary iPhone as it was: 16 points each side', () => {
    expect(screenPadding(393, { left: 0, right: 0 })).toEqual({ left: 16, right: 16, contentWidth: 361, wide: false });
  });

  it('keeps content clear of the side strip on the closed iPhone Duo', () => {
    const pad = screenPadding(466, { left: 0, right: STRIP });
    expect(pad).toEqual({ left: 16, right: STRIP + 16, contentWidth: 466 - STRIP - 32, wide: false });
  });

  it('follows the strip to the left side, as in Split View on the right half', () => {
    const pad = screenPadding(469, { left: STRIP, right: 0 });
    expect(pad.left).toBe(STRIP + 16);
    expect(pad.right).toBe(16);
  });

  it("uses iOS's wider margin on the open screen held upright, which is narrower than the readable width", () => {
    expect(screenPadding(669, { left: 0, right: 0 })).toEqual({ left: 20, right: 20, contentWidth: 629, wide: true });
  });

  it('centres a readable column between the strip and the far edge on the open screen held sideways', () => {
    const width = 951;
    const pad = screenPadding(width, { left: 0, right: STRIP });
    expect(pad.wide).toBe(true);
    expect(pad.contentWidth).toBe(READABLE_WIDTH);
    expect(width - pad.left - pad.right).toBe(READABLE_WIDTH);
    // Centred in the usable area (0 to width - STRIP), not the whole screen.
    const contentMiddle = (pad.left + (width - pad.right)) / 2;
    expect(contentMiddle).toBe((width - STRIP) / 2);
  });

  it('lets Home use the whole open screen, up to its own maximum', () => {
    expect(screenPadding(951, { left: 0, right: STRIP }, HOME_MAX_WIDTH)).toEqual({
      left: 20,
      right: STRIP + 20,
      contentWidth: 951 - STRIP - 40,
      wide: true,
    });
  });

  it('never gives a negative width', () => {
    expect(screenPadding(50, { left: 40, right: 40 }).contentWidth).toBe(0);
  });
});

describe('homeColumnCount', () => {
  it('shows two columns only when each is at least as wide as on a phone', () => {
    const closed = screenPadding(466, { left: 0, right: STRIP }, HOME_MAX_WIDTH).contentWidth;
    const openUpright = screenPadding(669, { left: 0, right: 0 }, HOME_MAX_WIDTH).contentWidth;
    const openSideways = screenPadding(951, { left: 0, right: STRIP }, HOME_MAX_WIDTH).contentWidth;
    expect([homeColumnCount(closed), homeColumnCount(openUpright), homeColumnCount(openSideways)]).toEqual([1, 1, 2]);
  });
});

describe('splitIntoColumns', () => {
  it('deals cards in turn, keeping the Edit Home order down each column', () => {
    expect(splitIntoColumns(['a', 'b', 'c', 'd', 'e'], 2)).toEqual([
      ['a', 'c', 'e'],
      ['b', 'd'],
    ]);
  });

  it('keeps one column as it is', () => {
    expect(splitIntoColumns(['a', 'b', 'c'], 1)).toEqual([['a', 'b', 'c']]);
  });
});

describe('chartHeight', () => {
  it('keeps the usual height on a phone-width card and grows on a wide one, up to the maximum', () => {
    expect(chartHeight(329, 170)).toBe(170);
    expect(chartHeight(560, 170)).toBe(235);
    expect(chartHeight(900, 170)).toBe(255);
  });
});
