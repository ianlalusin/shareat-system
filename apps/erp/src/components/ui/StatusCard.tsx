'use client';
/**
 * StatusCard - T-802: the page's status messages in one strip that opens over the page. Only `PageHeader` draws it.
 */
import { useEffect, useId, useRef, useState } from 'react';

export interface StatusLink {
  readonly text: string;
  readonly href: string;
}

export interface StatusLine {
  /** The store, shown first. Absent on a general line. */
  readonly name?: string;
  readonly text: string;
  readonly href?: string;
  /** A second link after the text, e.g. the oldest day. */
  readonly more?: StatusLink;
  /** Plain words after the links. */
  readonly tail?: string;
}

export interface StatusCardData {
  /** The closed strip's text. */
  readonly summary: string;
  /** The closed strip's text on a phone. */
  readonly short: string;
  readonly lines: readonly StatusLine[];
}

export function StatusCard({ summary, short, lines }: StatusCardData) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  if (lines.length === 0) return null;
  return (
    <div ref={wrap} data-status-card className="min-w-0 md:relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        data-erp-size="free"
        onClick={() => setOpen((o) => !o)}
        className="flex h-11 w-full min-w-0 items-center gap-2 rounded-md bg-ink px-4 text-left text-sm font-medium text-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
      >
        <span className="min-w-0 flex-1 truncate max-md:hidden">{summary}</span>
        <span className="whitespace-nowrap md:hidden">{short}</span>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={`h-4 w-4 shrink-0 ${open ? 'rotate-180' : ''}`}>
          <path d="M5 7l5 5 5-5" />
        </svg>
      </button>
      <ul
        id={id}
        hidden={!open}
        className="absolute inset-x-4 top-full z-30 max-h-[60dvh] overflow-y-auto rounded-md bg-ink px-4 py-2 text-sm text-canvas shadow-lg md:inset-x-0"
      >
        {lines.map((line, i) => (
          <li key={i} className="py-2">
            {line.name ? <strong className="font-semibold">{line.name}: </strong> : null}
            {line.href ? <a href={line.href} className="inline-flex min-h-6 items-center underline">{line.text}</a> : line.text}
            {line.more ? (
              <>
                {', '}
                <a href={line.more.href} className="inline-flex min-h-6 items-center underline">{line.more.text}</a>
              </>
            ) : null}
            {line.tail ? `, ${line.tail}` : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
