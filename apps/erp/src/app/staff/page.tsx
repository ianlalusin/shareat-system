import Link from 'next/link';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { requirePageAccess, StoreNotAvailable } from '../../lib/page-access';
import { issueAdminPinAction, upsertStorePositionAction } from './actions';
import { positionHolders } from './role-title';
import { positionsForStore, rosterForStore, staffStoresFor, withOrgPrincipal } from './lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { FilterRow } from '@/components/FilterRow';
import { Field, FlashBanner, FormGrid, Input, SignalTip, EmptyNote } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { IssueAdminPinConfirm } from './IssueAdminPinConfirm';
import { STAFF_PIN_RULES, STAFF_POSITION_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { withFlash } from '@/lib/flash';
import { can } from '@shareat/auth';
import { accessRepo, employmentRepo, pinAttemptsRepo } from '@shareat/db';
import { todayStateFor } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { canViewPhoto } from '../../lib/photo-link';
import { CardWall, Roster, ViewSwitch, type LiveEntry, type StaffPerson } from './StaffViews';
import { PinSignInPanel } from './PinSignInPanel';

export const metadata = { title: 'Staff — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  ok?: string;
  view?: string;
  q?: string;
}

export default async function StaffPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-435 / bible row 353 - enrol_staff OR manage_attendance (Ian Q2), for the viewer's own stores only.
  const { actor, refusal } = await requirePageAccess('/staff');
  if (refusal) return refusal;
  const stores = await staffStoresFor(actor);
  if (stores.length === 0) return <StoreNotAvailable />;
  // A requested store the viewer does not hold is one sentence - never a quiet fallback to another store.
  if (sp.store && !stores.some((s) => s.id === sp.store)) return <StoreNotAvailable />;
  // T-771 S1: the top-bar store, or one honest sentence when this viewer does not hold this page's word there.
  const vs = await viewingStoreFor(actor, sp.store, stores);
  if ('refusal' in vs) return vs.refusal;
  const storeId = vs.storeId;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Staff and positions</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [roster, positions] = await Promise.all([
    rosterForStore(actor, storeId),
    positionsForStore(actor.orgId, storeId),
  ]);

  // The Positions tab only uses names and ids - photos and live state are for the Cards and Roster views.
  // The ID cards are the default again (Ian, 2026-11-09); the table-first Roster is the
  // alternate view for scanning a long list.
  const view: 'cards' | 'roster' | 'positions' =
    sp.view === 'roster' ? 'roster' : sp.view === 'positions' ? 'positions' : 'cards';

  // T-387 S7 - photos (only where the viewer may open them) and the live state (only for manage_attendance here).
  // T-645: search the roster by name, any position held, and role. Cards and Roster views only.
  const q = readQ(sp.q);
  const rosterShown = roster.filter((r) => matchesQuery(q, r.displayName, r.role, ...r.positions.map((p) => p.name)));
  let people: StaffPerson[] = [];
  let states: Record<string, LiveEntry> | null = null;
  if (view !== 'positions') {
    const ids = rosterShown.map((r) => r.id);
    const [photoIds, liveStates] = await Promise.all([
      withOrgPrincipal(actor.orgId, (tx) => employmentRepo.photoFileIds(tx, ids)),
      withOrgPrincipal(actor.orgId, async (tx): Promise<Record<string, LiveEntry> | null> => {
        // A2: the non-logging check first (todayStateFor's own gate is manage_attendance at this store).
        if (!(await can(tx, actor, 'manage_attendance', { storeId }))) return null;
        return todayStateFor(tx, actor, storeId);
      }),
    ]);
    states = liveStates;
    people = await Promise.all(
      rosterShown.map(async (r) => {
        const fileId = photoIds.get(r.id) ?? null;
        const primary = r.positions.find((p) => p.isPrimary);
        return {
          id: r.id,
          displayName: r.displayName,
          employmentStatus: r.employmentStatus,
          startedOn: r.startedOn,
          primaryPosition: primary?.name ?? null,
          role: r.role,
          photoFileId: fileId && (await canViewPhoto(actor, fileId)) ? fileId : null,
        };
      }),
    );
  }
  const now = new Date();
  const today = toBusinessDate(now);
  const storeName = stores.find((s) => s.id === storeId)?.name ?? '';

  const canManagePositions =
    view === 'positions'
      ? await withOrgPrincipal(actor.orgId, (tx) => canAct(tx, actor, 'staff/actions.ts:upsertStorePositionAction', storeId))
      : false;

  // T-395 S2 - the PIN sign-in panel is for anyone holding enrol_staff at this store (R5).
  const pinStatus = await withOrgPrincipal(actor.orgId, async (tx) => {
    if (!(await can(tx, actor, 'enrol_staff', { storeId }))) return null;
    return pinAttemptsRepo.statusForStore(tx, storeId);
  });

  // T-412 (Ian Q1 "a"): an administrator approves destructive actions with their own PIN, and one who signs in by email only
  // has none - so whoever holds manage_users can issue one here, without an employment page.
  const adminPins = await withOrgPrincipal(actor.orgId, async (tx) => {
    if (!(await canAct(tx, actor, 'staff/actions.ts:issueAdminPinAction'))) return null;
    return accessRepo.listActiveAdminsWithPinState(tx, actor.orgId);
  });

  return (
    <Page density="table" className="space-y-8">
      <PageHeader title="Staff and positions" description={<>
            Who is on the roster at this store, which position they hold, and where they are in the day.
          </>} search={view !== 'positions' ? (
            /* Search sits in the title row (Ian, batch §6a): input and button on ONE line; the store and view ride along as hidden fields. */
            <FilterRow submitLabel="Search" className="!flex-nowrap !items-center !gap-2">
              <input type="hidden" name="view" value={view} />
              <input type="hidden" name="store" value={storeId} />
              <SearchBox q={q} placeholder="Name, code, position…" inline />
            </FilterRow>
          ) : undefined} actions={
        <Link href={`/staff/hire?store=${storeId}`} className="inline-flex min-h-11 items-center rounded-full border border-transparent bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover">
          Hire
        </Link>
      } />

      <FlashBanner full flash={sp} />

      <div className="flex flex-wrap items-end justify-between gap-4">
        <ViewSwitch view={view} storeId={storeId} />
      </div>

      {view === 'positions' ? (
      <section className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-medium">
          Positions
          <SignalTip kind="note" label="Positions">
            <span className="block">The six standard positions are shared by every store and cannot be renamed here.</span>
            <span className="block">A store may add its own.</span>
          </SignalTip>
        </h2>
        <ul className="space-y-2 text-sm">
          {positions.map((p) => {
            const holders = positionHolders(roster, p.id);
            return (
              <li key={p.id} className="rounded-lg border border-neutral-200 dark:border-neutral-800">
                <details>
                  <summary className="flex min-h-11 cursor-pointer items-center px-3 py-1.5">
                    {p.name}
                    {p.isCanonical && <span className="ml-1 text-xs text-muted">(standard)</span>}
                    <span className="ml-1">· {holders.length}</span>
                  </summary>
                  {holders.length === 0 ? (
                    <EmptyNote className="px-3 pb-2">Nobody holds this position here.</EmptyNote>
                  ) : (
                    <ul className="space-y-1 px-3 pb-2">
                      {holders.map((h) => (
                        <li key={h.id}>
                          <Link href={`/staff/${h.id}`} className="inline-flex min-h-6 items-center underline">
                            {h.displayName}
                          </Link>
                          {h.note && <span className="ml-2 text-xs text-neutral-500">{h.note}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              </li>
            );
          })}
        </ul>
        <ActionGate allowed={canManagePositions}>
          <CheckedForm
            rules={STAFF_POSITION_RULES}
            action={upsertStorePositionAction}
            className="flex flex-wrap items-end gap-3 border-t border-neutral-200 pt-3 dark:border-neutral-800"
          >
            <input type="hidden" name="storeId" value={storeId} />
            <Field label="Add a position" rule={STAFF_POSITION_RULES.name} className="flex-1 basis-0 sm:flex-none">
              <Input {...nativeAttrs(STAFF_POSITION_RULES.name)} placeholder="Barista" />
            </Field>
            <SubmitButton variant="secondary">
              Save
            </SubmitButton>
          </CheckedForm>
        </ActionGate>
      </section>
      ) : (
      <section className="space-y-3">
        <SearchCount q={q} shown={rosterShown.length} total={roster.length} />
        {q && roster.length > 0 && people.length === 0 ? (
          <NoMatches q={q} clearHref={clearSearchHref('/staff', { store: storeId, view })} />
        ) : people.length === 0 ? (
          <EmptyNote>Nobody hired here yet. &ldquo;Hire&rdquo; above starts one.</EmptyNote>
        ) : view === 'roster' ? (
          <Roster people={people} today={today} now={now} states={states} />
        ) : (
          <CardWall people={people} storeName={storeName} today={today} states={states} />
        )}
      </section>
      )}

      {pinStatus && <PinSignInPanel storeId={storeId} status={pinStatus} />}

      {adminPins && adminPins.length > 0 && (
        <section className="space-y-3 rounded-[20px] border border-surface-border bg-surface p-4">
          <h2 className="font-semibold">
            Administrator PINs
            <SignalTip kind="note" label="Administrator PINs">
              <span className="block">An administrator approves a void, a reversal, a delete or an opening-balances step with their own 6-digit PIN.</span>
              <span className="block">One who signs in by email only has no PIN until one is issued here.</span>
            </SignalTip>
          </h2>
          <ul className="divide-y divide-surface-border text-sm">
            {adminPins.map((a) => (
              <li key={a.personId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 basis-48">
                  <div className="font-medium">{a.displayName}</div>
                  <div className="text-xs text-muted">
                    {a.role === 'super_admin' ? 'Super admin' : 'Admin'} · {a.hasPin ? 'PIN issued' : 'No PIN yet'}
                  </div>
                </div>
                <IssueAdminPinConfirm displayName={a.displayName} hasPin={a.hasPin}>
                  {/* The form is an inline-size container (no intrinsic width), so it gets a basis and wraps under the name on a phone; the PIN field and button wrap inside it (T-589 B1). */}
                  <CheckedForm rules={STAFF_PIN_RULES} action={issueAdminPinAction} className="min-w-0 flex-1 basis-72">
                    <input type="hidden" name="personId" value={a.personId} />
                    <input type="hidden" name="storeId" value={storeId} />
                    <div className="flex flex-wrap items-end gap-2">
                      <FormGrid layout="fields" className="min-w-0 flex-1">
                        <Field label={`${a.hasPin ? 'New PIN' : 'PIN'} (6 digits)`} width="code" rule={STAFF_PIN_RULES.pin}>
                          <Input {...nativeAttrs(STAFF_PIN_RULES.pin)} type="password" autoComplete="off" className="w-full" />
                        </Field>
                      </FormGrid>
                      <SubmitButton variant="secondary" icon={null} pendingLabel="Issuing…">
                        {a.hasPin ? 'Re-issue PIN' : 'Issue PIN'}
                      </SubmitButton>
                    </div>
                  </CheckedForm>
                </IssueAdminPinConfirm>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Page>
  );
}
