/** T-667 S2 - the words and the link of the sign-in screen's tablet states. A page file may export only its page, so they live here. */
import type { PosTabletDeadReason } from '@shareat/auth';

/** Where "Set up this tablet" goes (T-667 S3): the guided set-up on the tablet itself. */
export const TABLET_SETUP_HREF = '/tablet-setup';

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

/** T-676 R5 - the one line on the PIN screen (and under the POS bar) when another tablet's cashier sign-in ended this tablet's. The tablet is named when the server could tell. */
export function supersededSentence(byTablet: string | null | undefined): string {
  return byTablet ? `Signed in on ${byTablet} instead.` : 'Signed in on another tablet instead.';
}

/** T-766 S1 - the waiting tablet's one sentence when its request was declined, cancelled, contested or timed out. */
export const TABLET_LINK_NOT_APPROVED_SENTENCE = 'This tablet was not approved. Ask the manager for a new code.';
