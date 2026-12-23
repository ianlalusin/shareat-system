import type { ReactNode } from 'react';
import { env } from '@shareat/core/env';
import { resolvePosTablet } from '@shareat/auth';
import { resolvePhotoBucket } from '../../lib/terminal/face/photo-bucket';
import { readPosTabletToken } from '../../lib/session';
import { ClockWorker } from './ClockWorker';
import { PhotoBucketProvider } from './PhotoBucketContext';
import { TabletJobsProvider } from './TabletJobsContext';

/**
 * T-659 S4: the server names the private photo bucket for the clock page (it is never read from NEXT_PUBLIC_*). The client page reads it from context and passes it to
 * `FaceClock` as `photoBucket`. Blank, or equal to the public bucket: `null`, and face capture is off.
 *
 * T-766 S2: the server also says whether THIS browser is a linked tablet whose POS switch is on, so the page can offer Cashier sign-in. It reads the tablet cookie on the auth door and nothing else; a lookup
 * that fails reads as "no" (the clock page must load whatever the database says).
 */
export const dynamic = 'force-dynamic';

export default async function ClockLayout({ children }: { children: ReactNode }) {
  const photoBucket = resolvePhotoBucket(env().FIREBASE_STORAGE_BUCKET, process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET);
  let posOn = false;
  try {
    const pairing = await resolvePosTablet(null, await readPosTabletToken());
    posOn = pairing?.posEnabled === true;
  } catch {
    posOn = false;
  }
  return (
    <PhotoBucketProvider photoBucket={photoBucket}>
      <ClockWorker />
      <TabletJobsProvider posOn={posOn}>{children}</TabletJobsProvider>
    </PhotoBucketProvider>
  );
}
