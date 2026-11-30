/** T-667 S2 - the words and the link of the sign-in screen's tablet states. A page file may export only its page, so they live here. */
import type { PosTabletDeadReason } from '@shareat/auth';

/**
 * Where "Set up this tablet" goes. T-667 S3 builds `/tablet-setup`; until it ships the set-up form is still the old settings page, which
 * needs a sign-in and sends the person back. S3 changes this one constant.
 */
export const TABLET_SETUP_HREF = '/settings/pos-tablet';

/** One plain sentence for each reason a tablet stopped working (T-667 S2 / spec s5 words: tablet, set up, removed; never pairing or terminal). */
export function deadTabletSentence(dead: PosTabletDeadReason, label: string): string {
  switch (dead) {
    case 'replaced':
      return `"${label}" was replaced by another tablet. It needs setting up again.`;
    case 'removed':
      return `A manager removed "${label}". It needs setting up again.`;
    case 'unused':
      return `"${label}" was not used for 30 days. It needs setting up again.`;
  }
}
