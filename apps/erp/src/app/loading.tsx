// busiest-first: exempt (loading skeleton, not a page of cards). (T-683)
import { Page } from '@/components/shell/Page';
import { RouteSkeleton } from '@/components/shell/RouteSkeleton';
import { SkeletonBlock } from '@/components/ui/Skeleton';

/** Shared route fallback: a title bar and an outline shaped like the page (UIUX Dec-19 S1); no synthetic balances, names or document statuses while data loads. */
export default function Loading() {
  return (
    <Page density="wide" loading>
      <div role="status" aria-label="Loading page" className="min-w-0 space-y-4">
        <span className="sr-only">Loading page…</span>
        <div aria-hidden="true" className="min-w-0 space-y-4">
          <SkeletonBlock className="h-6 w-1/3" />
          <RouteSkeleton />
        </div>
      </div>
    </Page>
  );
}
