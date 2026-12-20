import { Banner } from '@/components/ui';
import { POS_NEEDS_INTERNET_ONCE } from './messages';

/** POS-FIX: the "needs the internet once" banner, with WHY the last try failed in small plain words (never a secret). */
export function SnapshotBanner({ reason }: { reason: string | null | undefined }) {
  return (
    <Banner full tone="warning">
      {POS_NEEDS_INTERNET_ONCE}
      {reason ? <span className="mt-1 block text-xs opacity-80">Reason: {reason}. It tries again every 30 seconds.</span> : null}
    </Banner>
  );
}
