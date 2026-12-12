/**
 * T-695 - the job table: for ONE job at ONE store, every permission with two switches (This store, All stores) and a sentence, in the same look as the person table
 * (`../permissions/PersonTable.tsx`) and the same list (`capability-list.ts`). A switch is a small form that posts the flip from the saved state, so the table needs no client state:
 * This store -> `toggleDefaultAction` (holders reconciled), All stores -> `setDefaultAllStoresAction` (every active store, one transaction; standard jobs only).
 * Nothing here decides who may change a default - the domain does (`setPositionDefault` authorizes every call).
 */
import { capabilityTitle, type Capability } from '@shareat/auth';
import { areaTitle } from '../capability-list';
import { setDefaultAllStoresAction, toggleDefaultAction } from './actions';
import { blockedCellKey, overlapDisclosure, type ActiveDefaultsByPosition, type BlockedPeopleByCell, type GridScopeGroup, type OverlapCountsByPosition } from './lib';

const GRID = 'sm:grid sm:grid-cols-[minmax(0,2fr)_8rem_8rem_minmax(0,3fr)] sm:items-center sm:gap-4';

function JobSwitch({ on, label, action, fields }: { on: boolean; label: string; action: (fd: FormData) => void | Promise<void>; fields: Record<string, string> }) {
  return (
    <form action={action}>
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <input type="hidden" name="on" value={on ? 'false' : 'true'} />
      <button
        type="submit"
        role="switch"
        aria-checked={on}
        aria-label={label}
        className="inline-flex min-h-11 items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        <span aria-hidden="true" className={`relative inline-block h-6 w-11 rounded-full border transition-colors ${on ? 'border-success bg-success' : 'border-field-border bg-canvas'}`}>
          <span className={`absolute top-0.5 rounded-full bg-surface shadow transition-all ${on ? 'left-5' : 'left-0.5'}`} style={{ height: '1.125rem', width: '1.125rem' }} />
        </span>
        <span className="text-xs font-semibold max-sm:sr-only">{on ? 'On' : 'Off'}</span>
      </button>
    </form>
  );
}

function BlockedNote({ people }: { people: ReadonlyArray<{ personId: string; displayName: string }> | undefined }) {
  if (!people || people.length === 0) return null;
  const link = (p: { personId: string; displayName: string }, text: string) => (
    <a key={p.personId} href={`/admin/users/${p.personId}#permissions`} className="inline-flex min-h-11 items-center text-xs font-medium text-warning-ink underline underline-offset-2">
      {text}
    </a>
  );
  if (people.length === 1) return <p>{link(people[0]!, '1 person blocked')}</p>;
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-xs font-medium text-warning-ink">{people.length} people blocked</summary>
      <ul>
        {people.map((p) => (
          <li key={p.personId}>{link(p, p.displayName)}</li>
        ))}
      </ul>
    </details>
  );
}

export function JobTable({
  storeId,
  storeName,
  position,
  groups,
  activeDefaults,
  allStores,
  overlapCounts,
  blockedPeople,
  openCapability,
}: {
  storeId: string;
  storeName: string;
  position: { id: string; name: string; isCanonical: boolean };
  groups: readonly GridScopeGroup[];
  activeDefaults: ActiveDefaultsByPosition;
  /** null for a store-made position (it has no "all stores"). */
  allStores: { storeCount: number; onCounts: ReadonlyMap<Capability, number> } | null;
  overlapCounts: OverlapCountsByPosition;
  blockedPeople: BlockedPeopleByCell;
  openCapability: Capability | undefined;
}) {
  const here = activeDefaults.get(position.id) ?? new Set<Capability>();
  const areas = groups.flatMap((g) => g.areas.map((a) => ({ ...a, title: areaTitle(g.scope, a.label) })));
  const plural = `${position.name}s`;
  return (
    <div className="space-y-4">
      {areas.map((area) => (
        <details key={area.title} open={openCapability === undefined || area.capabilities.some((c) => c.capability === openCapability)} className="rounded-[14px] border border-surface-border">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-4 text-sm font-medium">
            <span>{area.title}</span>
            <span className="text-xs font-normal text-muted">{area.capabilities.filter((c) => here.has(c.capability)).length} on here</span>
          </summary>
          <div role="table" aria-label={area.title} className="divide-y divide-surface-border">
            <div role="row" className={`hidden px-4 py-2 text-xs font-medium text-muted ${GRID}`}>
              <span role="columnheader">Permission</span>
              <span role="columnheader">This store</span>
              <span role="columnheader">All stores</span>
              <span role="columnheader">What it means</span>
            </div>
            {area.capabilities.map(({ capability }) => {
              const on = here.has(capability);
              const count = allStores?.onCounts.get(capability) ?? 0;
              const allOn = allStores !== null && allStores.storeCount > 0 && count === allStores.storeCount;
              const note = overlapDisclosure(overlapCounts.get(position.id)?.get(capability) ?? 0);
              const fields = { storeId, positionId: position.id, capability };
              return (
                <div role="row" key={capability} data-capability={capability} className={`space-y-2 px-4 py-2 ${GRID}`}>
                  <span role="cell" className="text-sm font-medium">
                    {capabilityTitle(capability)}
                  </span>
                  <div className="flex items-center gap-4 sm:contents">
                    <span role="cell" className="flex flex-col text-xs text-muted">
                      <span className="sm:sr-only">This store</span>
                      <JobSwitch on={on} label={`${capabilityTitle(capability)} at ${storeName}`} action={toggleDefaultAction} fields={fields} />
                    </span>
                    <span role="cell" className="flex flex-col text-xs text-muted">
                      <span className="sm:sr-only">All stores</span>
                      {allStores ? (
                        <>
                          <JobSwitch on={allOn} label={`${capabilityTitle(capability)} at all stores`} action={setDefaultAllStoresAction} fields={fields} />
                          {count > 0 && !allOn && <span>{count} of {allStores.storeCount} stores</span>}
                        </>
                      ) : (
                        <span>This store only</span>
                      )}
                    </span>
                  </div>
                  <span role="cell" className="space-y-1 text-sm text-muted">
                    <span className="block">{allOn ? `${plural} get this at every store` : on ? `Every ${position.name} at ${storeName} gets this` : 'Not part of this job'}</span>
                    {note && <span className="block text-xs text-warning-ink">{note}</span>}
                    <BlockedNote people={blockedPeople.get(blockedCellKey(position.id, capability))} />
                  </span>
                </div>
              );
            })}
          </div>
        </details>
      ))}
    </div>
  );
}
