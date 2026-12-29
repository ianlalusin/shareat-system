import { SubmitButton } from '@/components/feedback/SubmitButton';
import { EditableRecord } from '@/components/forms';
import { Badge, ConfirmDestructive, DialogActions, Field, FormGrid, FormModal, Input, Select, SwitchField, Table, Td, Th, EmptyNote, SignalTip } from '@/components/ui';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import type { typedFor } from '@/lib/keep-typing';
import { createBannerAction, deactivateBannerAction, updateBannerAction } from './actions';
import { CLICK_LABEL, type BannerRow } from './lib';

type Banner = BannerRow;

function BannerFields({ b, storeId, typed }: { b?: Banner; storeId: string; typed?: ReturnType<typeof typedFor> }) {
  const fields = typed?.kind === 'typed' ? typed.fields : {};
  const kept = { fileId: typeof fields.imageFileId === 'string' ? fields.imageFileId : undefined, removed: fields.imageRemoved === '1' };
  return (
    <>
      <FormGrid>
        <Field size="L" label="Image">
          <PhotoUpload name="image" purpose="diner_banner" label="Banner image" storeId={storeId} kept={kept} />
        </Field>
        <Field size="M" label="When a diner taps it">
          <Select name="clickBehavior" defaultValue={b?.clickBehavior ?? 'close'} className="w-full" aria-label="When a diner taps it">
            <option value="close">Close the banner</option>
            <option value="link">Open a link</option>
          </Select>
        </Field>
        <Field size="L" label="Link (only for Open a link)" hint="Starts with https://">
          <Input name="linkUrl" type="url" inputMode="url" defaultValue={b?.linkUrl ?? ''} autoComplete="off" placeholder="https://" />
        </Field>
        <Field size="S" label="Order" hint="0 shows first">
          <Input name="sortOrder" type="text" defaultValue={String(b?.sortOrder ?? 0)} autoComplete="off" />
        </Field>
      </FormGrid>
      <SwitchField name="active" defaultOn={b?.active ?? true} label="Shown to diners" />
      <SignalTip kind="help" label="Banner">Diners see the first shown banner once when they join a table. Use a picture under 1 MB.</SignalTip>
    </>
  );
}

/**
 * T-727 rule 5: the store's promo banners (v1 "flash ads"). Table on desktop, stacked on a phone; Add; one Edit per banner (image, tap, link, order, shown); "Delete" sets the banner
 * inactive and keeps the row. The image preview opens through the brokered `/files/[id]` read (capability `manage_customer_app`), never a stored link.
 */
export function BannersSection({ storeId, banners, typedOf }: { storeId: string; banners: Banner[]; typedOf: Readonly<Record<string, ReturnType<typeof typedFor>>> }) {
  return (
    <section data-banners className="space-y-2 rounded-lg border border-surface-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-medium">Banners</h2>
        <FormModal trigger="+ Add banner" title="Add a banner" size="md">
          <form action={createBannerAction} className="space-y-4 text-sm">
            <input type="hidden" name="storeId" value={storeId} />
            <BannerFields storeId={storeId} />
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </form>
        </FormModal>
      </div>
      {banners.length === 0 ? (
        <EmptyNote>No banners yet. Add one and diners see it once when they join a table.</EmptyNote>
      ) : (
        <Table label="Banners" card={{ title: 'Banner', subtitle: 'Tap', keys: ['Shown', 'Order'] }}>
          <thead>
            <tr>
              <Th>Banner</Th>
              <Th>Tap</Th>
              <Th>Shown</Th>
              <Th numeric>Order</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {banners.map((b) => (
              <tr key={b.id} data-banner>
                <Td>
                  <PhotoThumb purpose="diner_banner" label="Banner image" existing={{ fileId: b.storedFileId, kind: 'image' }} size="sm" />
                </Td>
                <Td>{b.clickBehavior === 'link' ? `${CLICK_LABEL.link}: ${b.linkUrl ?? ''}` : CLICK_LABEL.close}</Td>
                <Td>{b.active ? <Badge tone="success" label="Shown" /> : <Badge tone="closed" label="Hidden" />}</Td>
                <Td className="text-right tabular-nums">{b.sortOrder}</Td>
                <Td className="text-right whitespace-nowrap">
                  <div data-card-ignore className="flex items-center justify-end">
                    <EditableRecord
                      quiet
                      action={updateBannerAction}
                      label="banner"
                      hidden={{ storeId, bannerId: b.id }}
                      typed={typedOf[b.id] ?? null}
                      extra={
                        b.active ? (
                          <form action={deactivateBannerAction} className="mt-2">
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="bannerId" value={b.id} />
                            <ConfirmDestructive tier="confirm" quiet label="Delete" consequence="Diners stop seeing this banner. The banner is kept, hidden, and can be shown again from its Edit." />
                          </form>
                        ) : null
                      }
                    >
                      <BannerFields b={b} storeId={storeId} typed={typedOf[b.id] ?? null} />
                    </EditableRecord>
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
