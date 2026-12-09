import { retireStorePositionAction, toggleDefaultAction } from './actions';
import {
  areaOnCount,
  overlapDisclosure,
  blockedCellKey,
  type ActiveDefaultsByPosition,
  type BlockedPeopleByCell,
  type GridAreaGroup,
  type GridPosition,
  type GridScopeGroup,
  type OverlapCountsByPosition,
} from './lib';
import { capabilityTitle, type Capability } from '@shareat/auth';
import { ConfirmDestructive } from '@/components/ui';

/**
 * T-688 R5 - "1 person blocked" under a default that has people blocked from it. One person: the words are the link to that person's Permissions. Several: the count opens the list.
 * 24px+ tap targets (`min-h-6`), the touch floor this screen's other small controls clear.
 */
function BlockedNote({ people }: { people: ReadonlyArray<{ personId: string; displayName: string }> | undefined }) {
  if (!people || people.length === 0) return null;
  const link = (p: { personId: string; displayName: string }, text: string) => (
    <a key={p.personId} href={`/admin/users/${p.personId}#permissions`} className="inline-flex min-h-6 items-center text-xs font-medium text-warning-ink underline underline-offset-2">
      {text}
    </a>
  );
  if (people.length === 1) return <p className="mt-2">{link(people[0]!, '1 person blocked')}</p>;
  return (
    <details className="mt-2">
      <summary className="inline-flex min-h-6 cursor-pointer items-center text-xs font-medium text-warning-ink">{people.length} people blocked</summary>
      <ul>
        {people.map((p) => (
          <li key={p.personId}>{link(p, p.displayName)}</li>
        ))}
      </ul>
    </details>
  );
}

// -------------------------------------------------------------------------------------------
// One immediate toggle per cell. Safe to render twice (desktop + mobile) — see actions.ts.
// -------------------------------------------------------------------------------------------

function ToggleButton({
  storeId,
  positionId,
  capability,
  active,
}: {
  storeId: string;
  positionId: string;
  capability: string;
  active: boolean;
}) {
  return (
    <form action={toggleDefaultAction}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="positionId" value={positionId} />
      <input type="hidden" name="capability" value={capability} />
      <input type="hidden" name="on" value={active ? 'false' : 'true'} />
      <button
        type="submit"
        aria-pressed={active}
        className={`w-full rounded-md border px-2 py-2 text-xs font-medium ${
          active
            ? 'border-success bg-success-soft text-success'
            : 'border-neutral-300 bg-surface text-neutral-500 hover:bg-neutral-50'
        }`}
      >
        {active ? 'On' : 'Off'}
      </button>
    </form>
  );
}

const SCOPE_TITLE: Record<string, string> = { store: 'Per store', org: 'Whole organization', platform: 'Platform' };

function InheritedBadge() {
  return (
    <span
      title="Every staff member already has this through the role matrix."
      className="flex w-full items-center justify-center rounded-md border border-neutral-200 bg-neutral-100 px-2 py-2 text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400"
    >
      On (role)
    </span>
  );
}

// -------------------------------------------------------------------------------------------
// T-337 §3 — ONE shared colgroup component. Called with the same `positions` in the header table
// and every area table, so React renders byte-identical markup every time — the mechanism, not a
// convention, behind "columns align because every table is sized from the same component".
// -------------------------------------------------------------------------------------------

function GridColgroup({ positionCount }: { positionCount: number }) {
  return (
    <colgroup>
      <col className="w-64" />
      {Array.from({ length: positionCount }).map((_, i) => (
        <col key={i} />
      ))}
    </colgroup>
  );
}

/** T-337 §3 desktop area summary, second line: "On: Cashier 7 · Cook 0 · …", in column order.
 *  Each `Name N` is its own `whitespace-nowrap` span so a wrap can only happen BETWEEN positions,
 *  never inside one (§3's wrap rule). New markup — tokens only, no `dark:`/`neutral-*`. A store-
 *  invented position carries the same `(this store)` marker the header th spans render (T-337
 *  review fix) — de-emphasised with `text-ink/60` rather than the header's own `dark:`-paired
 *  `neutral-400`, since this is new §3 markup — nested inside the position's own `whitespace-
 *  nowrap` span so it wraps with the name, never between them. */
function OnByPosition({
  positions,
  capabilities,
  activeDefaults,
}: {
  positions: readonly GridPosition[];
  capabilities: GridAreaGroup['capabilities'];
  activeDefaults: ActiveDefaultsByPosition;
}) {
  return (
    <span className="block text-xs font-normal text-ink/70">
      On:{' '}
      {positions.map((p, i) => (
        <span key={p.id} className="whitespace-nowrap">
          {i > 0 && ' · '}
          {p.name}
          {!p.isCanonical && <span className="ml-1 text-ink/60">(this store)</span>}{' '}
          {areaOnCount(capabilities, activeDefaults.get(p.id))}
        </span>
      ))}
    </span>
  );
}

// -------------------------------------------------------------------------------------------
// Desktop: a real comparison table — positions across, capabilities down (§C5). `hidden sm:table`.
//
// T-337 §3 — `<details>` cannot live inside a `<table>`, so this becomes: one header table (the
// original `<thead>`, Retire forms included, rendered ONCE), then per SCOPE a `<details open>`
// holding one `<details>` per AREA (never `open`), each with its own `<table>` — a plain-text
// position-name header row (no Retire form), then that area's capability rows. Every table shares
// `GridColgroup`, so the capability column and every position column line up across all of them.
// -------------------------------------------------------------------------------------------

export function DesktopGrid({
  storeId,
  positions,
  groups,
  activeDefaults,
  overlapCounts,
  blockedPeople,
  openCapability,
}: {
  storeId: string;
  positions: readonly GridPosition[];
  groups: readonly GridScopeGroup[];
  activeDefaults: ActiveDefaultsByPosition;
  overlapCounts: OverlapCountsByPosition;
  blockedPeople?: BlockedPeopleByCell;
  /** Amendment A1 — reopen the area a toggle's redirect landed on. Undefined/no match ⇒ every
   *  area stays closed, byte-identical to before this prop existed (contract point 4). */
  openCapability?: Capability;
}) {
  return (
    <div className="hidden overflow-x-auto rounded-lg border border-surface-border md:block">
      <table aria-label="Position access defaults" className="w-full min-w-[640px] table-fixed border-collapse text-sm">
        <GridColgroup positionCount={positions.length} />
        <thead className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
          <tr>
            <th className="px-3 py-2 font-medium">Capability</th>
            {positions.map((p) => (
              <th key={p.id} className="px-3 py-2 font-medium">
                {p.name}
                {!p.isCanonical && <span className="ml-1 text-xs text-neutral-500 dark:text-neutral-400">(this store)</span>}
                <span className="block text-xs font-normal text-neutral-500 dark:text-neutral-400">
                  {p.holderCount} holder{p.holderCount === 1 ? '' : 's'}
                </span>
                {!p.isCanonical && (
                  <form action={retireStorePositionAction} className="mt-1">
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="positionId" value={p.id} />
                    {/* T-262 / DEF-269 — a header control still has to clear the 24px touch floor;
                        the first draft was a 10px underlined word and the sweep caught it. Fixed
                        the control, never the baseline (T-290 §C10). */}
                    <ConfirmDestructive
                      tier="retype"
                      label="Retire position"
                      consequence="Retires this position. Its defaults are revoked and every holder is reconciled."
                      expectedName={p.name}
                    />
                  </form>
                )}
              </th>
            ))}
          </tr>
        </thead>
      </table>

      {groups.map(
        (group) =>
          group.areas.length > 0 && (
            <details key={group.scope} open className="border-t border-surface-border bg-surface">
              <summary className="cursor-pointer px-3 py-1.5 text-xs text-ink">
                <span className="font-medium uppercase tracking-wide">{SCOPE_TITLE[group.scope] ?? group.scope}</span> ·{' '}
                {group.areas.reduce((n, a) => n + a.capabilities.length, 0)} · {group.note}
              </summary>
              {group.areas.map((area) => (
                <details
                  key={area.area}
                  open={openCapability != null && area.capabilities.some((c) => c.capability === openCapability)}
                  className="border-t border-surface-border"
                >
                  <summary className="cursor-pointer px-3 py-1.5 text-xs text-ink">
                    <span className="font-medium">{area.label}</span> · {area.capabilities.length}
                    <OnByPosition positions={positions} capabilities={area.capabilities} activeDefaults={activeDefaults} />
                  </summary>
                  <table aria-label={area.label} className="w-full min-w-[640px] table-fixed border-collapse text-sm">
                    <GridColgroup positionCount={positions.length} />
                    <thead className="border-b border-surface-border bg-surface text-left text-ink">
                      <tr>
                        <th className="px-3 py-2 font-medium">Capability</th>
                        {positions.map((p) => (
                          <th key={p.id} className="px-3 py-2 font-medium">
                            {p.name}
                            {!p.isCanonical && <span className="ml-1 text-xs text-ink/60">(this store)</span>}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {area.capabilities.map((cell) => (
                        <tr key={cell.capability} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                          <td className="px-3 py-2 text-xs">
                            <span>{capabilityTitle(cell.capability)}</span>
                            <span className="block font-mono text-xs text-neutral-500 dark:text-neutral-400">
                              {cell.capability}
                            </span>
                            {cell.inherited && (
                              <span className="ml-2 rounded bg-neutral-100 px-1.5 py-0.5 text-xs font-sans text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                                inherited
                              </span>
                            )}
                          </td>
                          {positions.map((p) => {
                            const active = activeDefaults.get(p.id)?.has(cell.capability) ?? false;
                            const disclosure = active ? null : overlapDisclosure(overlapCounts.get(p.id)?.get(cell.capability) ?? 0);
                            return (
                              <td key={p.id} className="px-2 py-1.5">
                                {cell.inherited ? (
                                  <InheritedBadge />
                                ) : (
                                  <ToggleButton storeId={storeId} positionId={p.id} capability={cell.capability} active={active} />
                                )}
                                {disclosure && (
                                  <p className="mt-1 text-xs font-medium text-warning-ink">{disclosure}</p>
                                )}
                                {active && <BlockedNote people={blockedPeople?.get(blockedCellKey(p.id, cell.capability))} />}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              ))}
            </details>
          ),
      )}
    </div>
  );
}

// -------------------------------------------------------------------------------------------
// Mobile: one position per section, each capability a full-width touch row (§C5, the
// `settings/sales-channels/page.tsx` Radio idiom). `md:hidden`.
//
// T-337 §3 — three nesting levels: per-POSITION `<details>` (unchanged, first one open) ▸ per-
// SCOPE `<details open>` ▸ per-AREA `<details>` (never open).
// -------------------------------------------------------------------------------------------

export function MobileSections({
  storeId,
  positions,
  groups,
  activeDefaults,
  overlapCounts,
  blockedPeople,
  openCapability,
  openPositionId,
}: {
  storeId: string;
  positions: readonly GridPosition[];
  groups: readonly GridScopeGroup[];
  activeDefaults: ActiveDefaultsByPosition;
  overlapCounts: OverlapCountsByPosition;
  blockedPeople?: BlockedPeopleByCell;
  /** Amendment A1 — same reopen contract as `DesktopGrid.openCapability`, but scoped to the one
   *  position section named by `openPositionId`: other positions' copies of that same area stay
   *  closed. Undefined/no match ⇒ falls back to today's default (first position open). */
  openCapability?: Capability;
  openPositionId?: string;
}) {
  return (
    <div className="space-y-3 md:hidden">
      {positions.map((p, i) => (
        <details
          key={p.id}
          open={openPositionId != null ? p.id === openPositionId : i === 0}
          className="rounded-lg border border-neutral-200 dark:border-neutral-800"
        >
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            {p.name}
            {!p.isCanonical && <span className="ml-1 text-xs text-neutral-500 dark:text-neutral-400">(this store)</span>}
            <span className="ml-2 text-xs font-normal text-neutral-500 dark:text-neutral-400">
              {p.holderCount} holder{p.holderCount === 1 ? '' : 's'}
            </span>
          </summary>
          <div className="space-y-2 border-t border-neutral-200 p-3 dark:border-neutral-800">
            {groups.map(
              (group) =>
                group.areas.length > 0 && (
                  <details key={group.scope} open className="rounded-lg border border-surface-border bg-surface">
                    <summary className="cursor-pointer px-3 py-2 text-xs font-medium uppercase tracking-wide text-ink">
                      {SCOPE_TITLE[group.scope] ?? group.scope}
                    </summary>
                    <p className="px-3 pb-2 text-xs text-ink/70">{group.note}</p>
                    <div className="space-y-2 border-t border-surface-border p-2">
                      {group.areas.map((area) => {
                        const on = areaOnCount(area.capabilities, activeDefaults.get(p.id));
                        const isOpenArea =
                          openPositionId === p.id &&
                          openCapability != null &&
                          area.capabilities.some((c) => c.capability === openCapability);
                        return (
                          <details key={area.area} open={isOpenArea} className="rounded-lg border border-surface-border">
                            <summary className="cursor-pointer px-3 py-2 text-xs text-ink">
                              <span className="font-medium">{area.label}</span> · {on}/{area.capabilities.length} on
                            </summary>
                            <div className="space-y-2 border-t border-surface-border p-2">
                              {area.capabilities.map((cell) => {
                                const active = activeDefaults.get(p.id)?.has(cell.capability) ?? false;
                                const disclosure = active ? null : overlapDisclosure(overlapCounts.get(p.id)?.get(cell.capability) ?? 0);
                                return (
                                  <div key={cell.capability} className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
                                    <div className="flex items-center justify-between gap-3">
                                      <span className="min-w-0 text-xs">
                                        <span>{capabilityTitle(cell.capability)}</span>
                                        {cell.inherited && (
                                          <span className="ml-2 block font-sans text-xs text-neutral-500 dark:text-neutral-400">
                                            Every staff member already has this through the role matrix.
                                          </span>
                                        )}
                                        <span className="block font-mono text-xs text-neutral-500 dark:text-neutral-400">
                                          {cell.capability}
                                        </span>
                                      </span>
                                      <div className="w-24 shrink-0">
                                        {cell.inherited ? (
                                          <InheritedBadge />
                                        ) : (
                                          <ToggleButton storeId={storeId} positionId={p.id} capability={cell.capability} active={active} />
                                        )}
                                      </div>
                                    </div>
                                    {disclosure && (
                                      <p className="mt-2 text-xs font-medium text-warning-ink">{disclosure}</p>
                                    )}
                                    {active && <BlockedNote people={blockedPeople?.get(blockedCellKey(p.id, cell.capability))} />}
                                  </div>
                                );
                              })}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  </details>
                ),
            )}
            {!p.isCanonical && (
              <form action={retireStorePositionAction} className="pt-2">
                <input type="hidden" name="storeId" value={storeId} />
                <input type="hidden" name="positionId" value={p.id} />
                <ConfirmDestructive
                  tier="retype"
                  label="Retire position"
                  consequence="Retires this position. Its defaults are revoked and every holder is reconciled."
                  expectedName={p.name}
                />
              </form>
            )}
          </div>
        </details>
      ))}
    </div>
  );
}
