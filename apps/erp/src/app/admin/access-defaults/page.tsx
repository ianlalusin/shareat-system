import { requirePageAccess } from '../../../lib/page-access';
import { copyDefaultsAction, retireStorePositionAction, sameForEveryStoreAction } from './actions';
import { defaultsAcrossStores, gridCapabilityGroups, gridDataForStore, parseOpenParams, storesForActor, withOrgPrincipal } from './lib';
import { JobTable } from './JobTable';
import { applyToEveryoneAction } from './actions';
import { ResetModal } from '../permissions/ResetModal';
import { jobResetRows } from '../permissions/job-reset';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Button, ConfirmDestructive, Field, FlashBanner, Select, StorePicker } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { ADMIN_COPY_DEFAULTS_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Position access defaults — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  ok?: string;
  error?: string;
  // Amendment A1 — the toggle redirect's reopen hint. Untrusted: `parseOpenParams` validates.
  cap?: string | string[];
  pos?: string | string[];
}

// T-337 review fix — gridCapabilityGroups() has no per-request input (no actor, no store), so it
// is the same value on every request; computed once at module load instead of once per request.
// Safe ONLY because GridScopeGroup/GridAreaGroup are readonly end to end and nothing here mutates
// this value — never push/sort a returned array or its nested arrays in place.
const CAPABILITY_GROUPS = gridCapabilityGroups();

/**
 * `/admin/access-defaults` — T-290. `docs/tasks/290-access-defaults-screen.md`.
 *
 * Answers, per store: *"what can a Cashier do here?"* Positions across, capabilities down, one
 * toggle per (position, capability) writing a `position_capability_defaults` row and fanning it
 * out to every current holder through T-289's `reconcilePositionGrants`.
 *
 * ⭐ **Read is ungated; every write is gated in `actions.ts`** — see `lib.ts`'s header for why
 * (mirrors `admin/users/lib.ts`).
 *
 * ⚠️ **Two markups of the same cells, CSS-toggled, not JS-toggled** — a `sm:` comparison table and
 * a mobile per-position accordion (§C5: phone portrait is the canvas; the grid becomes one
 * position per section at narrow widths, never a horizontally-scrolling table). Both are always in
 * the DOM; only one is ever visible via `hidden sm:table` / `sm:hidden`. This is safe ONLY because
 * every cell is an immediate toggle BUTTON encoding "flip the current persisted state" — see
 * `actions.ts`'s `toggleDefaultAction` header for why a batched checkbox form cannot be duplicated
 * the same way.
 */
export default async function AccessDefaultsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/admin/access-defaults');
  // ⭐ T-288 — the READ gate, matching every other admin screen (Ian, 2026-09-12: "do both hide
  // the menu and gate the reads"). `/admin/access-defaults` is not yet in `route-capability.ts`'s
  // map (the orchestrator adds that row at commit time, after the T-288 lane lands), so `refusal`
  // is always null today — §C3's "ungated read" holds regardless of when that row lands.
  if (refusal) return refusal;

  const stores = await storesForActor(actor);

  if (stores.length === 0) {
    return (
      <Page density="table">
        <h1 className="text-2xl font-semibold">Position access defaults</h1>
        <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">
          You are not assigned to any store, so there is nothing to set up here.
        </p>
      </Page>
    );
  }

  const storeId = sp.store && stores.some((s) => s.id === sp.store) ? sp.store : stores[0]!.id;
  const otherStores = stores.filter((s) => s.id !== storeId);

  const { positions, activeDefaults, overlapCounts, blockedPeople } = await gridDataForStore(actor, storeId);
  const nonEmptyGroups = CAPABILITY_GROUPS.filter((g) => g.areas.length > 0);
  const canonicalPositions = positions.filter((p) => p.isCanonical);
  // T-695: `pos` picks the job (it is also what a switch redirects back with); the first standard job otherwise.
  const { openCapability, openPositionId } = parseOpenParams({ cap: sp.cap, pos: sp.pos }, positions.map((p) => p.id));
  const job = positions.find((p) => p.id === openPositionId) ?? canonicalPositions[0] ?? positions[0];
  const storeName = stores.find((s) => s.id === storeId)?.name ?? '';
  const allStores = job && job.isCanonical ? await defaultsAcrossStores(actor, job.id) : null;
  const reset = job
    ? await withOrgPrincipal(actor.orgId, (tx) => jobResetRows(tx, actor, { storeId, storeName, positionId: job.id, covered: activeDefaults.get(job.id) ?? new Set() }))
    : { rows: [], skipped: 0 };
  const CHIP_ON = 'inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-sm font-medium text-surface';
  const CHIP_OFF = 'inline-flex min-h-11 items-center rounded-full border border-surface-border bg-canvas px-4 text-sm font-medium';

  return (
    <Page density="wide" className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Position access defaults</h1>
        <PageDescription>
          What can a Cashier do here? Choose a store and a job, then switch on what everyone in that job can do on top of their role. This only adds access. It cannot take away anything the
          role already gives.
        </PageDescription>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <StorePicker stores={stores.map((s) => ({ id: s.id, name: s.name }))} currentId={storeId} basePath="/admin/access-defaults" params={job?.isCanonical ? { pos: job.id } : {}} />
      </div>
      {positions.length > 0 && (
        <nav aria-label="Job" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Job</span>
          {positions.map((p) =>
            p.id === job?.id ? (
              <span key={p.id} aria-current="page" className={CHIP_ON}>
                {p.name}
              </span>
            ) : (
              <a key={p.id} href={`/admin/access-defaults?${new URLSearchParams({ store: storeId, pos: p.id }).toString()}`} className={CHIP_OFF}>
                {p.name}
              </a>
            ),
          )}
        </nav>
      )}

      <FlashBanner flash={sp} />

      {!job ? (
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          This store has no positions yet. The standard positions are added when the organization is
          created. If none appear here, please report it.
        </p>
      ) : (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted">
              {job.name} at {storeName} · {job.holderCount} {job.holderCount === 1 ? 'person' : 'people'}
            </p>
            <ResetModal mode="job" rows={reset.rows} action={applyToEveryoneAction} hidden={{ storeId, positionId: job.id }} />
          </div>
          {reset.skipped > 0 && <p className="text-xs text-muted">{reset.skipped} {reset.skipped === 1 ? 'person' : 'people'} you may not change {reset.skipped === 1 ? 'is' : 'are'} not listed.</p>}
          <JobTable
            storeId={storeId}
            storeName={storeName}
            position={job}
            groups={nonEmptyGroups}
            activeDefaults={activeDefaults}
            allStores={allStores}
            overlapCounts={overlapCounts}
            blockedPeople={blockedPeople}
            openCapability={openCapability}
          />
          {!job.isCanonical && (
            <form action={retireStorePositionAction}>
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="positionId" value={job.id} />
              <ConfirmDestructive tier="retype" label="Retire position" consequence="Retires this position. Its defaults are revoked and every holder is reconciled." expectedName={job.name} />
            </form>
          )}
        </section>
      )}

      {canonicalPositions.length > 0 && (
        <section className="space-y-2 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Same for every store</h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Copies this position&rsquo;s saved defaults at this store to every other active store.
            Standard positions only. A position made for one store stays with that store.
          </p>
          {/* T-690: ONE position select + ONE worded button (it was one identical icon button per position). */}
          <form action={sameForEveryStoreAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="storeId" value={storeId} />
            <Field label="Position">
              <Select name="positionId">
                {canonicalPositions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="secondary" icon={null}>
              Copy to every store
            </Button>
          </form>
        </section>
      )}

      {otherStores.length > 0 && (
        <section className="space-y-2 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Copy defaults from&hellip;</h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Copies every default of the standard positions from the other store into this one. A
            position made for one store is never copied. This is a one-time copy: the two stores do
            not stay in sync afterwards.
          </p>
          <CheckedForm rules={ADMIN_COPY_DEFAULTS_RULES} action={copyDefaultsAction} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="storeId" value={storeId} />
            <Field label="From" rule={ADMIN_COPY_DEFAULTS_RULES.sourceStoreId}>
              <Select {...nativeAttrs(ADMIN_COPY_DEFAULTS_RULES.sourceStoreId)}>
                {otherStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="secondary">
              Copy
            </Button>
          </CheckedForm>
        </section>
      )}
    </Page>
  );
}
