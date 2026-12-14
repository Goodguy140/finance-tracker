/**
 * Where a screen's content sits across its width, worked out from the space the screen has and its
 * safe-area insets, so it runs in Node.
 *
 * On iPhone Duo, apps built with the iOS 27.1 SDK go edge to edge, and iOS moves the status bar,
 * Dynamic Island, toolbar buttons and tab bar into a strip down one side (the right, or the left in
 * Split View). That strip is a left or right safe-area inset. A scroll view only takes the insets of
 * the way it scrolls (top and bottom), so content padded from the screen's edge alone runs under
 * the strip. Open, the inner screen is about as wide as an iPad mini, so content is also kept to a
 * readable width there rather than stretched across it.
 *
 * Widths come from the screen's own frame, never from the device: a sheet, Split View and the
 * closed and open screens each get what they actually have.
 */

/** The margin between the edge of the usable area and content, as iOS's own layout margins. */
export const COMPACT_MARGIN = 16;
export const WIDE_MARGIN = 20;
/** At this much usable width a screen counts as wide (iOS's regular width): the open iPhone Duo, not the closed one. */
export const WIDE_MIN_WIDTH = 600;
/** The widest lists and forms grow, about iOS's readable content width; wider screens centre them. */
export const READABLE_WIDTH = 672;
/** Home lays out cards in columns at least this wide, so a card is never narrower than on a phone. */
export const HOME_COLUMN_MIN = 340;
export const HOME_COLUMN_GAP = 24;
/** Home's columns together never grow past this. */
export const HOME_MAX_WIDTH = 1040;

export type HorizontalInsets = { left: number; right: number };

export type ScreenPadding = {
  /** Padding on each side of the content: the inset, the margin, and half of any width left over. */
  left: number;
  right: number;
  /** The width the content gets between that padding. */
  contentWidth: number;
  /** Whether the usable width is a wide (regular width) one. */
  wide: boolean;
};

/**
 * The horizontal padding for content in a screen `width` points wide with these insets: clear of
 * whatever iOS put along either side, iOS's margin inside that, and, past `maxContentWidth`, centred
 * in the usable area (between the insets, not the whole screen).
 */
export function screenPadding(width: number, insets: HorizontalInsets, maxContentWidth: number = READABLE_WIDTH): ScreenPadding {
  const left = Math.max(insets.left, 0);
  const right = Math.max(insets.right, 0);
  const usable = Math.max(width - left - right, 0);
  const wide = usable >= WIDE_MIN_WIDTH;
  const margin = wide ? WIDE_MARGIN : COMPACT_MARGIN;
  const room = Math.max(usable - margin * 2, 0);
  const extra = room > maxContentWidth ? Math.floor((room - maxContentWidth) / 2) : 0;
  return {
    left: left + margin + extra,
    right: right + margin + extra,
    contentWidth: Math.min(room, maxContentWidth),
    wide,
  };
}

/** How many columns of cards Home shows in content this wide: two once each can be as wide as a phone's. */
export function homeColumnCount(contentWidth: number): 1 | 2 {
  return contentWidth >= HOME_COLUMN_MIN * 2 + HOME_COLUMN_GAP ? 2 : 1;
}

/**
 * Cards dealt into columns in turn, so the first cards sit side by side at the top and each column
 * keeps the order the person chose in Edit Home. A card never changes column when another card on
 * Home grows or shrinks (opening "How this is worked out"), which balancing by height would do.
 */
export function splitIntoColumns<T>(items: readonly T[], columns: number): T[][] {
  const count = Math.max(1, Math.floor(columns));
  const out: T[][] = Array.from({ length: count }, () => []);
  items.forEach((item, i) => out[i % count].push(item));
  return out;
}

/** A chart's height for its width: its usual height on a phone, taller on a wide card, up to `max`. */
export function chartHeight(width: number, base: number, max: number = Math.round(base * 1.5)): number {
  return Math.round(Math.min(Math.max(width * 0.42, base), Math.max(base, max)));
}
