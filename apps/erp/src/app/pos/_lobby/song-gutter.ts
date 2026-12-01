/**
 * POS-FIX (Ian, 30 Nov 2026: the round music button covered the right end of "Finish - print" at 1280x800). The button floats at right-4, 56 px wide, so on
 * sm+ the page keeps a gutter of 80 px (5rem) on the right while the button exists: content never runs underneath it. On a phone the button sits above
 * the bottom bar and the page already keeps `pb-24`.
 */
export const SONG_GUTTER_CLASS = 'sm:pr-20';
export const songGutterClass = (buttonShown: boolean): string => (buttonShown ? SONG_GUTTER_CLASS : '');
