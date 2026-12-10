/**
 * The reasons a reviewer can give for rejecting a camera clock-in. A fixed list (a 'use server' file may export only async functions, so it lives here): the audit row
 * carries a plain sentence from this list, never typed text about a person's face. T-659 S3.
 */
export const REJECT_REASONS = {
  not_them: 'This is not the person',
  no_face: 'The photo shows no face',
  unclear: 'The photo is too unclear to tell',
  other: 'Another reason',
} as const;
