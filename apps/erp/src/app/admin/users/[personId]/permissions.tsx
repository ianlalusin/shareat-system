/**
 * T-688 R7/R4 - "Permissions": the SAME list as the global Access defaults grid (`../../capability-list.ts` - one shared source, no second list), each row showing what that
 * permission is for THIS person at the store being looked at, with the matching control: Tick (give it), Untick for this person (turn it off for them alone, everyone else keeps it),
 * Unblock (give it back). Ian, 5 Dec 2026: "i can untick to staff 1 but every other staff is unaffected" and "mirrored 1 is to 1 to profile permissions".
 *
 * A store-scoped permission is judged at ONE store, chosen with the store links at the top (`?store=`); an org-scoped one is the same everywhere.
 * The gate is `grant_capability` and it is enforced by the server actions (`blockCapabilityAction`, `unblockCapabilityAction`, `setCapabilityGrantAction`) - nothing here hides a rule.
 */
import { capabilityTitle, type Capability, type Role } from '@shareat/auth';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { ADMIN_BLOCK_CAPABILITY_RULES, ADMIN_UNBLOCK_CAPABILITY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, Button, Field, FormGrid, Input } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { gridCapabilityGroups } from '../../capability-list';
import { blockCapabilityAction, setCapabilityGrantAction, unblockCapabilityAction } from '../actions';
import { permissionStateFor, permissionStateLine, type GrantWithSource, type PermissionState, type PersonBlockView } from '../lib';

/** Built once: it has no per-request input (same as the grid's own `CAPABILITY_GROUPS`). */
const GROUPS = gridCapabilityGroups();

const SCOPE_TITLE = { store: 'Per store', org: 'Whole organization', platform: 'Platform' } as const;

export function PermissionsSection({
  personId,
  role,
  stores,
  storeId,
  grants,
  blocks,
  isSelf,
}: {
  personId: string;
  role: Role | null;
  stores: ReadonlyArray<{ id: string; name: string; inScope: boolean }>;
  /** The store being looked at; null when the organisation has none. */
  storeId: string | null;
  /** Active grants only. */
  grants: readonly GrantWithSource[];
  blocks: readonly PersonBlockView[];
  isSelf: boolean;
}) {
  const storeName = stores.find((s) => s.id === storeId)?.name ?? null;
  const canChange = !isSelf && role !== 'super_admin';
  const stateOf = (capability: Capability): PermissionState => permissionStateFor({ capability, role, storeId, grants, blocks });
  const formatDate = (d: Date) => formatBusinessDateTime(d, { dateStyle: 'long' });

  return (
    <section id="permissions" className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div>
        <h2 className="font-medium">Permissions</h2>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          The same list as Access defaults. &ldquo;Untick for this person&rdquo; turns one permission off for them alone — everyone else with the same job keeps it, and it stays off
          through a job change until you unblock it.
        </p>
        {isSelf && <p className="mt-2 text-xs text-warning-ink">This is you. You cannot change your own permissions — ask another admin.</p>}
        {role === 'super_admin' && <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">A Super admin can never be blocked from a permission.</p>}
      </div>

      {stores.length > 1 && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-neutral-600 dark:text-neutral-400">Looking at</span>
          {stores.map((s) =>
            s.id === storeId ? (
              <span key={s.id} aria-current="true" className="inline-flex min-h-11 items-center rounded-lg border border-neutral-900 px-4 font-medium dark:border-neutral-100">
                {s.name}
              </span>
            ) : (
              <a key={s.id} href={`/admin/users/${personId}?store=${encodeURIComponent(s.id)}#permissions`} className="inline-flex min-h-11 items-center rounded-lg border border-neutral-200 px-4 underline-offset-2 hover:underline dark:border-neutral-800">
                {s.name}
              </a>
            ),
          )}
        </p>
      )}

      {GROUPS.filter((g) => g.areas.length > 0).map((group) => (
        <div key={group.scope} className="space-y-2">
          <p className="text-xs">
            <span className="uppercase tracking-wide">{SCOPE_TITLE[group.scope]}</span>{' '}
            <span className="text-neutral-500 dark:text-neutral-400">
              {group.scope === 'store' ? (storeName ? `at ${storeName}. ` : '') : ''}
              {group.note}
            </span>
          </p>
          {group.areas.map((area) => {
            const states = area.capabilities.map((c) => ({ c: c.capability, state: stateOf(c.capability) }));
            const on = states.filter((x) => x.state.kind !== 'off' && x.state.kind !== 'blocked').length;
            const blocked = states.filter((x) => x.state.kind === 'blocked').length;
            return (
              <details key={area.area} className="rounded-lg border border-neutral-200 dark:border-neutral-800" open={blocked > 0}>
                <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm font-medium">
                  <span>{area.label}</span>
                  <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
                    {on} on{blocked > 0 ? ` · ${blocked} blocked` : ''}
                  </span>
                </summary>
                <div role="list" className="divide-y divide-neutral-200 dark:divide-neutral-800">
                  {states.map(({ c, state }) => (
                    <div role="listitem" key={c} data-capability={c} className="space-y-2 px-4 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm">{capabilityTitle(c)}</span>
                        {state.kind === 'blocked' ? <Badge tone="closed" label="Blocked" /> : state.kind === 'off' ? <Badge tone="closed" label="Off" /> : <Badge tone="success" label="On" />}
                      </div>
                      <p className="text-xs text-neutral-600 dark:text-neutral-400">{permissionStateLine(state, formatDate)}</p>
                      <Control personId={personId} capability={c} state={state} storeId={storeId} storeScoped={group.scope === 'store'} canChange={canChange} />
                    </div>
                  ))}
                </div>
              </details>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/** The matching control for one row. A store-scoped block needs a store to name; with none, the row shows its state only. */
function Control({
  personId,
  capability,
  state,
  storeId,
  storeScoped,
  canChange,
}: {
  personId: string;
  capability: Capability;
  state: PermissionState;
  storeId: string | null;
  storeScoped: boolean;
  canChange: boolean;
}) {
  if (!canChange) return null;
  if (state.kind === 'blocked') {
    return (
      <CheckedForm rules={ADMIN_UNBLOCK_CAPABILITY_RULES} action={unblockCapabilityAction} className="space-y-2">
        <input type="hidden" name="personId" value={personId} />
        <input type="hidden" name="blockId" value={state.block.id} />
        {storeId && <input type="hidden" name="storeId" value={storeId} />}
        <FormGrid>
          <Field label="Reason to unblock" size="L" rule={ADMIN_UNBLOCK_CAPABILITY_RULES.reason}>
            <Input {...nativeAttrs(ADMIN_UNBLOCK_CAPABILITY_RULES.reason)} placeholder="Reason to unblock" className="w-full" />
          </Field>
        </FormGrid>
        <Button type="submit" variant="secondary">
          Unblock
        </Button>
      </CheckedForm>
    );
  }
  if (state.kind === 'off') {
    if (!state.grantable) return null;
    return (
      <form action={setCapabilityGrantAction}>
        <input type="hidden" name="personId" value={personId} />
        <input type="hidden" name="granted" value="true" />
        <input type="hidden" name="capability" value={capability} />
        <Button type="submit" variant="secondary">
          Tick for this person
        </Button>
      </form>
    );
  }
  if (storeScoped && !storeId) return null;
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm underline underline-offset-2">Untick for this person</summary>
      <CheckedForm rules={ADMIN_BLOCK_CAPABILITY_RULES} action={blockCapabilityAction} className="mt-2 space-y-2">
        <input type="hidden" name="personId" value={personId} />
        <input type="hidden" name="capability" value={capability} />
        {storeScoped && storeId && <input type="hidden" name="storeId" value={storeId} />}
        <FormGrid>
          <Field label="Reason to turn it off" size="L" rule={ADMIN_BLOCK_CAPABILITY_RULES.reason}>
            <Input {...nativeAttrs(ADMIN_BLOCK_CAPABILITY_RULES.reason)} placeholder="Reason to turn it off" className="w-full" />
          </Field>
        </FormGrid>
        <Button type="submit" variant="primary">
          Turn off for this person
        </Button>
      </CheckedForm>
    </details>
  );
}
