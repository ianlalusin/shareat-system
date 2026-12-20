/**
 * FlashBanner — T-387 S3. Renders `error`, `warning` and `notice` from a `withFlash` result as Banners, in that
 * order. `ok` is deliberately NOT rendered: the Toaster shows it (S4).
 * `Flash` is a type-only import: the flash module pulls `next/headers` into every render.
 */
import type { Flash } from '@/lib/flash';
import { Banner } from './Banner';

export function FlashBanner({
  flash,
  fieldLabels,
  full,
  suppress,
}: {
  readonly flash: Pick<Flash, 'error' | 'warning' | 'notice' | 'field'>;
  /** T-387 S4: element id -> label. A refusal that names a `field` links to it only when its label is listed here. */
  readonly fieldLabels?: Readonly<Record<string, string>>;
  /** T-767 S4: show every word of each message (POS, staff, clock, tablet-setup, sign-in, print views). Default: a long message shows its first sentence and a tip. */
  readonly full?: boolean;
  /** T-767 render fix: a refused Decide reopens its window, which shows these same words at its top; the page-level copy behind it is not drawn (so it is not announced twice). */
  readonly suppress?: boolean;
}) {
  if (suppress) return null;
  const label = flash.field ? fieldLabels?.[flash.field] : undefined;
  return (
    <>
      {flash.error ? (
        label && flash.field ? (
          <Banner tone="error" fieldId={flash.field} fieldLabel={label} full={full}>
            {flash.error}
          </Banner>
        ) : (
          <Banner tone="error" full={full}>{flash.error}</Banner>
        )
      ) : null}
      {flash.warning ? <Banner tone="warning" full={full}>{flash.warning}</Banner> : null}
      {flash.notice ? <Banner tone="info" full={full}>{flash.notice}</Banner> : null}
    </>
  );
}
