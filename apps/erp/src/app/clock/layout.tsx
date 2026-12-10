import type { ReactNode } from 'react';
import { env } from '@shareat/core/env';
import { resolvePhotoBucket } from '../../lib/terminal/face/photo-bucket';
import { PhotoBucketProvider } from './PhotoBucketContext';

/**
 * T-659 S4: the server names the private photo bucket for the clock page (it is never read from NEXT_PUBLIC_*). The client page reads it from context and passes it to
 * `FaceClock` as `photoBucket`. Blank, or equal to the public bucket: `null`, and face capture is off.
 */
export const dynamic = 'force-dynamic';

export default function ClockLayout({ children }: { children: ReactNode }) {
  const photoBucket = resolvePhotoBucket(env().FIREBASE_STORAGE_BUCKET, process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
  return <PhotoBucketProvider photoBucket={photoBucket}>{children}</PhotoBucketProvider>;
}
