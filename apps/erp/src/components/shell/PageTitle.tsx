import type { ReactNode } from 'react';
import { SignalTip } from '@/components/ui/SignalTip';

export interface PageTitleProps {
  readonly children: ReactNode;
  /** The explanation of the page, behind the circle right after the title. Record data never goes here. */
  readonly note?: ReactNode;
  /** Layout of the title block in its row. */
  readonly className?: string;
}

/** The page's `h1`, with its explanation behind the circle. The tip sits outside the `h1`, so the heading keeps only its own words. */
export function PageTitle({ children, note, className }: PageTitleProps) {
  return (
    <div className={`flex min-w-0 items-center${className ? ` ${className}` : ''}`}>
      <h1 title={typeof children === 'string' ? children : undefined} className="min-w-0 text-2xl font-semibold">
        {children}
      </h1>
      {note ? (
        <SignalTip kind="note" label="About this page">
          {note}
        </SignalTip>
      ) : null}
    </div>
  );
}
