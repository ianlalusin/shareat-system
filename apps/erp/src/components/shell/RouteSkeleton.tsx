'use client';

/** UIUX Dec-19 S1: the route fallback's outline, chosen from the pathname by `skeletonKindFor`. */
import { usePathname } from 'next/navigation';
import { SkeletonDashboard, SkeletonForm, SkeletonRecord, SkeletonTable } from '../ui/Skeleton';
import { skeletonKindFor } from './skeleton-kind';

export function RouteSkeleton() {
  const pathname = usePathname();
  // No pathname (a test, or a render outside the app router): the commonest outline.
  const kind = pathname ? skeletonKindFor(pathname) : 'table';
  if (kind === 'dashboard') return <SkeletonDashboard />;
  if (kind === 'form') return <SkeletonForm />;
  if (kind === 'record') return <SkeletonRecord />;
  return <SkeletonTable />;
}
