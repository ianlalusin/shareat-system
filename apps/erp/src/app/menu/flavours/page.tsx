// busiest-first: Your flavours first, then Rename or retire; the one-off import is last. (T-683)
import Link from 'next/link';
import { menuRepo } from '@shareat/db';
import { previewFlavourMerge } from '@shareat/domain';
import { heldCapabilities } from '@shareat/auth';
import { MENU_OPTION_VALUE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { CheckedForm } from '@/components/forms';
import { Badge, Banner, Field, FlashBanner, FormGrid, Input, SignalTip, EmptyNote } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { storesInScope, withOrgPrincipal } from '../lib';
import { ArrangeList } from '../arrange/ArrangeList';
import { addFlavourAction, mergeFlavoursAction, renameFlavourAction, reorderFlavoursAction, setFlavourStatusAction, startFlavourListAction } from './actions';

export const metadata = { title: 'Flavours - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

/**
 * T-653: ONE list of flavours for the whole menu. Add, rename, retire and arrange them here; each package and each refill then ticks the flavours it allows on its own page
 * (Menu, the item, "Flavours this package allows" / "Flavours this refill allows"). A flavour retired here disappears from every package and refill.
 */
export default async function FlavoursPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/menu/flavours');
  if (refusal) return refusal;

  const data = await withOrgPrincipal(actor.orgId, async (tx) => {
    const held = await heldCapabilities(tx, actor);
    const canManage = held.has('manage_menu');
    const group = await menuRepo.getFlavoursGroup(tx, actor.orgId);
    const values = group ? await menuRepo.valuesOfGroup(tx, actor.orgId, group.id) : [];
    const preview = canManage ? await previewFlavourMerge(actor, tx) : null;
    // A flavour with no offer in force at any store is invisible at the POS: say so on the screen (offers are set per store, on the store's menu page).
    const offered = new Set(
      group ? (await menuRepo.optionOffersInForceOfValues(tx, actor.orgId, values.filter((v) => v.status === 'active').map((v) => v.id), await menuRepo.nowCeilMs(tx))).map((o) => o.optionValueId) : [],
    );
    const stores = canManage ? await storesInScope(tx, actor) : [];
    return { canManage, group, values, preview, offered, stores };
  });
  const { canManage, group, values, preview, offered, stores } = data;
  const active = [...values].filter((v) => v.status === 'active').sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const retired = values.filter((v) => v.status === 'retired');

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        title="Flavours"
        description="One list of flavours for the whole menu. Each package and each refill then ticks the flavours it allows, on its own page. Retire a flavour here and it disappears from every package and refill."
        actions={
          <Link href="/menu" className={NAV_LINK}>
            Back to the menu
          </Link>
        }
      />

      <FlashBanner flash={sp} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}

      {!group ? (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="text-lg font-semibold">Start your flavour list</h2>
          <p className="text-sm">You have no flavour list yet. Start one, add your flavours, then tick the flavours each package and refill allows.</p>
          {canManage ? (
            <form action={startFlavourListAction}>
              <SubmitButton title="Start list (your flavour list)" aria-label="Start list (your flavour list)" variant="primary">
                Start list
              </SubmitButton>
            </form>
          ) : (
            <p className="text-sm text-muted">Only a menu manager can start it.</p>
          )}
        </section>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="min-w-0 space-y-4 rounded-[14px] border border-surface-border p-4">
            <h2 className="text-lg font-semibold">Your flavours</h2>
            {canManage && (
              <CheckedForm rules={MENU_OPTION_VALUE_RULES} action={addFlavourAction} className="space-y-4">
                <FormGrid>
                  <Field label="New flavour" className="text-sm" rule={MENU_OPTION_VALUE_RULES.name}>
                    <Input {...nativeAttrs(MENU_OPTION_VALUE_RULES.name)} className="w-full" />
                  </Field>
                </FormGrid>
                <SubmitButton variant="secondary">
                  Add flavour
                </SubmitButton>
              </CheckedForm>
            )}
            {active.length === 0 ? (
              <EmptyNote>No flavours yet. Add the first one above.</EmptyNote>
            ) : canManage ? (
              <ArrangeList
                key={`f:${active.map((v) => v.id).join()}`}
                rows={active.map((v) => ({ id: v.id, label: v.name }))}
                action={reorderFlavoursAction}
                hidden={{ optionGroupId: group.id }}
                noun="flavour"
              />
            ) : (
              <ol className="list-decimal pl-4 text-sm">
                {active.map((v) => (
                  <li key={v.id}>{v.name}</li>
                ))}
              </ol>
            )}
            {canManage && active.some((v) => !offered.has(v.id)) && (
              <div className="space-y-1 text-sm">
                <p className="flex items-center font-medium">
                  Not offered at any store yet
                  <SignalTip kind="warning" label="Not offered at any store">
                  A flavour no store offers cannot be picked at the till. Switch it on, with its price change, on each store's menu page:{' '}
                  {stores.map((s, i) => (
                    <span key={s.id}>
                      {i > 0 && ', '}
                      <Link href={`/menu/stores/${s.id}`} className={NAV_LINK}>
                        {s.name}
                      </Link>
                    </span>
                  ))}
                  .
                  </SignalTip>
                </p>
                <p>{active.filter((v) => !offered.has(v.id)).map((v) => v.name).join(', ')}</p>
              </div>
            )}
          </section>

          {canManage && (
            <section className="min-w-0 space-y-4 rounded-[14px] border border-surface-border p-4">
              <h2 className="text-lg font-semibold">Rename or retire</h2>
              {active.map((v) => (
                <div key={v.id} className="flex flex-wrap items-end gap-4 border-t border-surface-border pt-4 first:border-t-0 first:pt-0">
                  <CheckedForm rules={MENU_OPTION_VALUE_RULES} action={renameFlavourAction} className="flex flex-wrap items-end gap-4">
                    <input type="hidden" name="id" value={v.id} />
                    <Field label={`Rename ${v.name}`} className="text-sm" rule={MENU_OPTION_VALUE_RULES.name}>
                      <Input {...nativeAttrs(MENU_OPTION_VALUE_RULES.name)} placeholder={v.name} className="w-full" />
                    </Field>
                    <SubmitButton variant="secondary">
                      Rename
                    </SubmitButton>
                  </CheckedForm>
                  <form action={setFlavourStatusAction}>
                    <input type="hidden" name="id" value={v.id} />
                    <input type="hidden" name="status" value="retired" />
                    <SubmitButton variant="secondary" aria-label={`Retire ${v.name}`}>
                      Retire
                    </SubmitButton>
                  </form>
                </div>
              ))}
              {retired.length > 0 && (
                <div className="space-y-2 border-t border-surface-border pt-4">
                  <h3 className="font-medium">Retired</h3>
                  {retired.map((v) => (
                    <form key={v.id} action={setFlavourStatusAction} className="flex flex-wrap items-center gap-4">
                      <input type="hidden" name="id" value={v.id} />
                      <input type="hidden" name="status" value="active" />
                      <span className="text-sm">{v.name}</span>
                      <Badge status="retired" />
                      <SubmitButton variant="secondary" aria-label={`Bring back ${v.name}`}>
                        Bring back
                      </SubmitButton>
                    </form>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {canManage && preview && (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="flex items-center text-lg font-semibold">
            Use these flavours
            <SignalTip kind="help" label="Use these flavours">
              You already built flavour groups on individual items. This brings them into the one list. Nothing is deleted: the old groups are retired and keep their history. Each item keeps the same flavours it offers now, and each new flavour goes on sale at the same stores, with the same price change, as the old one is today.
            </SignalTip>
            <SignalTip kind="warning" label="Use these flavours">Do this when no table is being seated: tablets keep the old flavours for up to 5 minutes.</SignalTip>
          </h2>
          {preview.clashes.length > 0 && (
            <Banner tone="error">
              <p className="font-medium">These flavours cannot be merged yet. Make the price change the same for each, then come back.</p>
              <ul className="list-disc pl-4">
                {preview.clashes.map((c) => (
                  <li key={c.name}>{`${c.name}: different price changes at ${c.stores.join(', ')}`}</li>
                ))}
              </ul>
            </Banner>
          )}
          <div className="space-y-1 text-sm">
            <p className="font-medium">{`Goes on your flavour list (${preview.names.length}${preview.hasList ? '' : ', a new list'})`}</p>
            <ul className="list-disc pl-4">
              {preview.names.map((n) => (
                <li key={n.name}>{`${n.isNew ? n.name : `${n.name} (already there)`}: ${n.offeredAt.length > 0 ? `on sale at ${n.offeredAt.join(', ')}` : 'not on sale at any store'}`}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-2 text-sm">
            {preview.groups.map((g) => (
              <div key={g.groupId}>
                <p className="font-medium">{`${g.name}: ${g.values.join(', ') || 'no flavours'}`}</p>
                {g.targets.length === 0 ? (
                  <p className="text-muted">Not used by any item, so it is simply retired.</p>
                ) : (
                  <ul className="list-disc pl-4">
                    {g.targets.map((t) => (
                      <li key={`${t.kind}:${t.id}`}>{`${t.label}: guests pick ${t.min} to ${t.max}${t.skipped ? '. Already uses the flavour list, so it is left as it is.' : ''}`}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
          <form action={mergeFlavoursAction}>
            <SubmitButton variant="primary" title="Use these flavours" aria-label="Use these flavours" disabled={preview.clashes.length > 0}>
              Use these
            </SubmitButton>
          </form>
        </section>
      )}
    </Page>
  );
}
