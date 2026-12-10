/**
 * T-659 S4: which bucket the tablet may upload a face-punch selfie to. Pure, so the server layout and the tests share one rule.
 *
 * The private bucket (`FIREBASE_STORAGE_BUCKET`, server env) is the only acceptable target. Blank, or equal to the PUBLIC default bucket
 * (`NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, world-readable), means face capture is OFF on the page: no bucket is passed and no upload is attempted.
 */
export function resolvePhotoBucket(privateBucket: string | undefined | null, publicBucket: string | undefined | null): string | null {
  const priv = (privateBucket ?? '').trim();
  if (!priv) return null;
  if (priv === (publicBucket ?? '').trim()) return null;
  return priv;
}

/** The plain line the tablet shows when the page has no private bucket. */
export const PHOTO_CAPTURE_OFF_LINE = 'Photo capture is off on this tablet. Clock-in still works with your PIN.';
