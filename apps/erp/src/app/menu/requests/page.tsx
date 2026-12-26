import Link from 'next/link';
import { heldCapabilities } from '@shareat/auth';
import { menuRepo } from '@shareat/db';
import { requirePageAccess } from '@/lib/page-access';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { KeepSiblingForms } from '@/components/forms/KeepSiblingForms';
import { Badge, Banner, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, Select, Table, Td, Th, EmptyNote } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { MENU_REQUEST_REJECT_RULES, MENU_REQUEST_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import {
  approveItemRequestAction,
  markItemRequestDuplicateAction,
  rejectItemRequestAction,
  submitItemRequestAction,
  withdrawItemRequestAction,
} from './actions';
import { ITEM_REQUEST, ITEM_REQUEST_DECISION } from './typed-forms';
import { confirmTokenFor, listActiveItemNames, listCategories, myRequests, openRequests, storesInScope, withOrgPrincipal, type RequestRow } from '../lib';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Item requests - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

const TYPE_LABEL: Record<string, string> = { a_la_carte: 'À la carte', package: 'Package', refill: 'Refill' };

/** How a request ended, in words. */
function outcome(r: RequestRow): string {
  switch (r.status) {
    case 'open':
      return 'Open';
    case 'approved':
      return r.resolvedItemName ? `Approved: added as ${r.resolvedItemName}` : 'Approved';
    case 'duplicate':
      return `Duplicate of ${r.resolvedItemName ?? 'an item already on the menu'}`;
    case 'rejected':
      return r.resolutionNote ? `Rejected: ${r.resolutionNote}` : 'Rejected';
    case 'withdrawn':
      return 'Withdrawn';
  }
}

export default async function MenuRequestsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/menu/requests');
  if (refusal) return refusal;

  const loaded = await withOrgPrincipal(actor.orgId, async (tx) => {
    const held = await heldCapabilities(tx, actor);
    const resolver = held.has('add_menu_item');
    const stores = await storesInScope(tx, actor);
    const categories = await listCategories(tx, actor.orgId);
    const mine = await myRequests(tx, actor);
    const queue = resolver ? await openRequests(tx, actor.orgId) : [];
    const likely = new Map<string, { id: string; name: string }[]>();
    for (const q of queue) likely.set(q.id, (await menuRepo.similarMenuItems(tx, actor.orgId, q.name)).map((m) => ({ id: m.id, name: m.name })));
    const items = resolver ? await listActiveItemNames(tx, actor.orgId) : [];
    return { resolver, stores, categories, mine, queue, likely, items };
  });
  const { resolver, stores, categories, mine, queue, likely, items } = loaded;
  // T-771 S4: the request is for the top bar's store; there is no store select in the form.
  const vs = stores.length > 0 ? await viewingStoreFor(actor, undefined, stores) : null;
  if (vs && 'refusal' in vs) return vs.refusal;
  const storeId = vs?.storeId;
  const activeCategories = categories.filter((c) => c.status === 'active');

  const typed = typedFor(sp, ITEM_REQUEST, '', actor.personId);
  const kept = typed?.kind === 'typed' ? typed.fields : {};
  const one = (name: string): string => {
    const v = kept[name];
    return typeof v === 'string' ? v : '';
  };
  // "Send request anyway" replaces the button only while the look-alike warning is on screen.
  const showAnyway = Boolean(sp.warning) && one('name') !== '';

  return (
    <Page density="table" className="space-y-4">
      <PageHeader title="Item requests" description={<>
            Ask for an item that is not on the menu yet. We check the name against what is already there first, so the same dish is not
            added twice. The head office adds the item or tells you why not.
          </>} actions={
        <div className="flex items-center gap-2">
          <Link href="/menu" className={NAV_LINK}>
            Back to the menu
          </Link>
          {stores.length > 0 && storeId && (
            <FormModal
              trigger="+ Request item"
              title="Request an item"
              size="md"
              defaultOpen={typed?.kind === 'typed'}
            >
              <CheckedForm rules={MENU_REQUEST_RULES} action={submitItemRequestAction} className="space-y-4">
              <FormGrid>
                <input type="hidden" name="storeId" value={storeId} />
                <Field label="Name" className="text-sm" rule={MENU_REQUEST_RULES.name}>
                  <Input {...nativeAttrs(MENU_REQUEST_RULES.name)} defaultValue={one('name')} className="w-full" />
                </Field>
                <Field label="Type" className="text-sm">
                  <Select name="itemType" defaultValue={one('itemType') || 'a_la_carte'} className="w-full">
                    <option value="a_la_carte">À la carte</option>
                    <option value="package">Package</option>
                    <option value="refill">Refill</option>
                  </Select>
                </Field>
                <Field label="Category (a hint, optional)" className="text-sm">
                  <Select name="categoryId" defaultValue={one('categoryId')} className="w-full">
                    <option value="">-</option>
                    {activeCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Note (optional)" span="wide" className="text-sm">
                  <Input name="note" defaultValue={one('note')} className="w-full" />
                </Field>
              </FormGrid>
              <p className="mt-2 text-sm text-muted">For: <strong>{stores.find((s) => s.id === storeId)?.name}</strong></p>
              <DialogActions>
                <SubmitButton variant="primary" title={showAnyway ? 'Send anyway (send the request anyway)' : undefined} name={showAnyway ? 'confirmed' : undefined} value={showAnyway ? confirmTokenFor(one('name')) : undefined}>
                  {showAnyway ? 'Send anyway' : 'Request item'}
                </SubmitButton>
              </DialogActions>
              </CheckedForm>
            </FormModal>
          )}
        </div>
      } />

      <FlashBanner flash={sp} suppress={queue.some((q) => typedFor(sp, ITEM_REQUEST_DECISION, q.id, actor.personId) !== null)} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}

      {resolver && (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="text-lg font-semibold">{queue.length > 0 ? `Waiting for a decision (${queue.length})` : 'Waiting for a decision'}</h2>
          {queue.length === 0 && <EmptyNote>Nothing is waiting.</EmptyNote>}
          {queue.length > 0 && (
            <Table label="Item requests waiting for a decision">
              <thead>
                <tr>
                  <Th>Item</Th>
                  <Th>Type</Th>
                  <Th>Asked by / store</Th>
                  <Th>Note</Th>
                  <Th>Decision</Th>
                </tr>
              </thead>
              {queue.map((q) => {
                const matches = likely.get(q.id) ?? [];
                // T-767 S3: a refused decision reopens THIS request's Decide window with what was typed (the action keeps it, keyed by the request id).
                const decided = typedFor(sp, ITEM_REQUEST_DECISION, q.id, actor.personId);
                const keptDecision = decided?.kind === 'typed' ? decided.fields : {};
                const decision = (name: string): string | undefined => {
                  const v = keptDecision[name];
                  return typeof v === 'string' ? v : undefined;
                };
                return (
                  <tbody key={q.id}>
                    <tr className="align-top">
                      <Td className="font-medium">
                        {q.name}
                        {matches.length > 0 && <p className="mt-2 text-xs font-normal text-muted">{`Looks like: ${matches.map((m) => m.name).join(', ')}`}</p>}
                      </Td>
                      <Td>{TYPE_LABEL[q.itemType] ?? q.itemType}</Td>
                      <Td className="text-muted">{`${q.requesterName} for ${q.storeName}`}</Td>
                      <Td className="text-muted">{q.note ?? ''}</Td>
                      <Td>
                        <FormModal
                          trigger="Decide"
                          triggerVariant="secondary"
                          triggerIcon={null}
                          triggerLabel={`Decide: ${q.name}`}
                          title={`Decide: ${q.name}`}
                          size="md"
                          defaultOpen={decided !== null}
                        >
                        {decided !== null && <FlashBanner flash={sp} />}
                        <KeepSiblingForms className="space-y-8">
                  <form action={approveItemRequestAction} className="space-y-4">
                    {q.itemType === 'a_la_carte' && (
                      <Field label="Category for the new item" className="text-sm">
                        <Select name="categoryId" defaultValue={decision('categoryId') ?? q.categoryId ?? activeCategories[0]?.id} className="w-full">
                          {activeCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    )}
                    <DialogActions>
                      <SubmitButton variant="primary" name="id" value={q.id}>
                        Approve
                      </SubmitButton>
                    </DialogActions>
                  </form>
                  <form action={markItemRequestDuplicateAction} className="space-y-4">
                    <Field label="Already on the menu as" className="text-sm">
                      <Select name="itemId" defaultValue={decision('itemId') ?? matches[0]?.id ?? ''} className="w-full">
                        <option value="">-</option>
                        {items.map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <DialogActions>
                      <SubmitButton variant="secondary" name="id" value={q.id}>
                        Mark duplicate
                      </SubmitButton>
                    </DialogActions>
                  </form>
                  <CheckedForm rules={MENU_REQUEST_REJECT_RULES} action={rejectItemRequestAction} className="space-y-4">
                    <input type="hidden" name="id" value={q.id} />
                    <Field label="Reason" className="text-sm" rule={MENU_REQUEST_REJECT_RULES.note}>
                      <Input {...nativeAttrs(MENU_REQUEST_REJECT_RULES.note)} defaultValue={decision('note') ?? ''} className="w-full" />
                    </Field>
                    <DialogActions>
                      <SubmitButton variant="danger">
                        Reject
                      </SubmitButton>
                    </DialogActions>
                  </CheckedForm>
                        </KeepSiblingForms>
                        </FormModal>
                      </Td>
                    </tr>
                  </tbody>
                );
              })}
            </Table>
          )}
        </section>
      )}

      {stores.length === 0 && (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="text-lg font-semibold">Request an item</h2>
          <p className="text-sm text-muted">You are not assigned to any store, so you cannot send a request.</p>
        </section>
      )}

      <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
        <h2 className="text-lg font-semibold">Your requests</h2>
        {mine.length === 0 && <EmptyNote>You have not asked for anything yet.</EmptyNote>}
        {mine.length > 0 && (
          <Table label="Your item requests">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Type / store</Th>
                <Th>Status</Th>
                <Th>Outcome</Th>
                <Th>Action</Th>
              </tr>
            </thead>
            <tbody>
              {mine.map((r) => (
                <tr key={r.id}>
                  <Td className="font-medium">{r.name}</Td>
                  <Td className="text-muted">{`${TYPE_LABEL[r.itemType] ?? r.itemType}, ${r.storeName}`}</Td>
                  <Td>
                    <Badge status={r.status} />
                  </Td>
                  <Td>{outcome(r)}</Td>
                  <Td>
                    {r.status === 'open' && (
                      <form action={withdrawItemRequestAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <SubmitButton variant="ghost">
                          Withdraw
                        </SubmitButton>
                      </form>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </Page>
  );
}
