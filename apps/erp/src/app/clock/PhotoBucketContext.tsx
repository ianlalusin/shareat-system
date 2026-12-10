'use client';
import { createContext, useContext, type ReactNode } from 'react';

/** T-659 S4: the private bucket name, handed down by the server layout (`layout.tsx`). `null` = face capture is off on this page. */
const PhotoBucketContext = createContext<string | null>(null);

export function PhotoBucketProvider({ photoBucket, children }: { photoBucket: string | null; children: ReactNode }) {
  return <PhotoBucketContext.Provider value={photoBucket}>{children}</PhotoBucketContext.Provider>;
}

export function usePhotoBucket(): string | null {
  return useContext(PhotoBucketContext);
}
