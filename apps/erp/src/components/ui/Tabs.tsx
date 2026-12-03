/**
 * Tabs - the T-674 kit's tab strip: each tab is a plain link to `?tab=<key>` (so the URL is the state, back works, a tab can be shared), with a count and a
 * yellow "N needs setup" attention count beside the name. Server-renderable: no hooks. The current tab has a 2px brand underline; a phone scrolls the strip
 * sideways and never wraps it. `params` are other query values kept on every link (for example the store).
 */
import Link from 'next/link';

export interface TabItem {
  readonly key: string;
  readonly label: string;
  /** How many things are in the tab. Undefined/null = no number shown. */
  readonly count?: number | null;
  /** How many of them need attention. Shown in yellow as "N needs setup" when above 0. */
  readonly attention?: number;
}

export interface TabsProps {
  readonly basePath: string;
  readonly items: readonly TabItem[];
  readonly current: string;
  /** Names the landmark for a screen reader, e.g. "Menu sections". */
  readonly label: string;
  readonly params?: Record<string, string>;
  /** Query parameter that carries the tab (default "tab"). */
  readonly param?: string;
  /** Words after the attention count (default "needs setup"). */
  readonly attentionWords?: string;
}

// Two whole string literals: the touch-target census only resolves a named constant whose initializer is a literal.
const TAB_CURRENT = 'inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap border-b-2 border-brand px-4 text-sm font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink';
const TAB_OTHER = 'inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap border-b-2 border-transparent px-4 text-sm font-semibold text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink';

export function tabHref(basePath: string, param: string, params: Record<string, string>, key: string): string {
  return `${basePath}?${new URLSearchParams({ ...params, [param]: key }).toString()}`;
}

export function Tabs({ basePath, items, current, label, params = {}, param = 'tab', attentionWords = 'needs setup' }: TabsProps) {
  return (
    <div className="relative">
      <nav aria-label={label} className="flex overflow-x-auto border-b border-surface-border">
        {items.map((t) => {
          const isCurrent = t.key === current;
          return (
            <Link key={t.key} href={tabHref(basePath, param, params, t.key)} aria-current={isCurrent ? 'page' : undefined} className={isCurrent ? TAB_CURRENT : TAB_OTHER}>
              <span>{t.label}</span>
              {t.count !== undefined && t.count !== null && <span className="tabular-nums">{t.count}</span>}
              {t.attention !== undefined && t.attention > 0 && (
                <span data-tab-attention className="rounded-full bg-warning-soft px-2 text-xs text-warning-ink">{`${t.attention} ${attentionWords}`}</span>
              )}
            </Link>
          );
        })}
      </nav>
      {/* A phone scrolls the strip: a fade on the right edge says there is more. */}
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface to-transparent md:hidden" />
    </div>
  );
}
