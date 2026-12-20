'use client';
import { createContext, useContext, type ReactNode } from 'react';

/** T-766 S2: whether the tablet this page runs on also has POS switched on (so the page offers Cashier sign-in), read by the server layout from the tablet cookie. `false` for any other browser. */
const TabletJobsContext = createContext<boolean>(false);

export function TabletJobsProvider({ posOn, children }: { posOn: boolean; children: ReactNode }) {
  return <TabletJobsContext.Provider value={posOn}>{children}</TabletJobsContext.Provider>;
}

export function useTabletPosOn(): boolean {
  return useContext(TabletJobsContext);
}
