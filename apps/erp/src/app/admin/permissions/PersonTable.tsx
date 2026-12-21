'use client';

/**
 * T-695 - the person's Permissions table: Permission | This store | All stores | What it means. One switch per cell; a change that makes an exception (off something the job gives,
 * on something it does not) opens a Reason field on that row only, a change back to the job's setting saves at once. The server action decides everything; the switches decide nothing.
 * Phone: each row stacks (name, the two switches on one line, the sentence).
 */
import { useState, useTransition } from 'react';
import { Button, ConfirmDestructive, Field, FormGrid, Input, Switch, SwitchTrack, EmptyNote } from '@/components/ui';
import { setPersonPermissionAction } from '@/app/admin/users/actions';

export interface PersonTableRow {
  readonly capability: string;
  readonly label: string;
  readonly group: string;
  readonly scope: 'store' | 'org' | 'platform';
  readonly personHere: boolean;
  readonly personAllStores: boolean | 'mixed';
  readonly jobHere: boolean;
  readonly jobAllStores: boolean | 'mixed';
  readonly changed: boolean;
  /** T-695 ruling 5: the person holds this by a person-level hand grant, so turning "All stores" off takes that grant away. */
  readonly handGrantAllStores?: boolean;
  readonly sentence: string;
}

type Pending = { capability: string; where: 'here' | 'all'; on: boolean };

const GRID = 'sm:grid sm:grid-cols-[minmax(0,2fr)_8rem_8rem_minmax(0,3fr)] sm:items-center sm:gap-4';

export function PersonTable({
  personId,
  storeId,
  rows,
  action,
  blockedBecause,
  hereBlockedBecause = null,
}: {
  personId: string;
  storeId: string | null;
  rows: readonly PersonTableRow[];
  action: (formData: FormData) => void | Promise<void>;
  blockedBecause: string | null;
  /** T-771 S5: why the per-store ('here') switches are read-only when the store looked at is not one this person works at; null = same as `blockedBecause`. */
  hereBlockedBecause?: string | null;
}) {
  const [query, setQuery] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState('');
  const [busy, start] = useTransition();

  const send = (p: Pending, why: string) => {
    const fd = new FormData();
    fd.set('personId', personId);
    if (storeId) fd.set('storeId', storeId);
    fd.set('capability', p.capability);
    fd.set('where', p.where);
    fd.set('on', String(p.on));
    fd.set('reason', why);
    start(async () => {
      await action(fd);
    });
  };
  const toggle = (row: PersonTableRow, where: 'here' | 'all') => {
    const current = where === 'here' ? row.personHere : row.personAllStores === true;
    const on = !current;
    const job = row.scope === 'org' ? row.jobHere : where === 'here' ? row.jobHere : row.jobAllStores;
    // A change is an exception unless it puts the permission back to what the job gives. "All stores" off is a standing decision whenever the job gives it anywhere.
    const exception = job === 'mixed' ? true : where === 'all' && row.scope === 'store' && !on ? job !== false : on !== job;
    const p: Pending = { capability: row.capability, where, on };
    if (exception) {
      setPending(p);
      setReason('');
    } else {
      setPending(null);
      send(p, '');
    }
  };

  const needle = query.trim().toLowerCase();
  const shown = rows.filter((r) => (!changedOnly || r.changed) && (needle === '' || r.label.toLowerCase().includes(needle)));
  const groups = [...new Set(shown.map((r) => r.group))];
  const CHIP_ON = 'inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-sm font-medium text-surface';
  const CHIP_OFF = 'inline-flex min-h-11 items-center rounded-full border border-surface-border bg-canvas px-4 text-sm font-medium';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search permissions"
          aria-label="Search permissions"
          className="min-h-11 w-full rounded-[12px] border border-field-border bg-field px-4 text-sm sm:w-auto sm:min-w-64"
        />
        <button type="button" aria-pressed={!changedOnly} className={changedOnly ? CHIP_OFF : CHIP_ON} onClick={() => setChangedOnly(false)}>
          All
        </button>
        <button type="button" aria-pressed={changedOnly} className={changedOnly ? CHIP_ON : CHIP_OFF} onClick={() => setChangedOnly(true)}>
          Changed for this person
        </button>
      </div>
      {shown.length === 0 && <EmptyNote>{changedOnly ? 'Nothing is changed for this person.' : 'No permission matches that search.'}</EmptyNote>}
      {groups.map((g) => {
        const inGroup = shown.filter((r) => r.group === g);
        return (
          <details key={g} open className="rounded-[14px] border border-surface-border">
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-4 text-sm font-medium">
              <span>{g}</span>
              <span className="text-xs font-normal text-muted">{inGroup.filter((r) => r.changed).length} changed</span>
            </summary>
            <div role="table" aria-label={g} className="divide-y divide-surface-border">
              <div role="row" className={`hidden px-4 py-2 text-xs font-medium text-muted ${GRID}`}>
                <span role="columnheader">Permission</span>
                <span role="columnheader">This store</span>
                <span role="columnheader">All stores</span>
                <span role="columnheader">What it means</span>
              </div>
              {inGroup.map((r) => {
                const isPending = pending?.capability === r.capability;
                return (
                  <div role="row" key={r.capability} data-capability={r.capability} className={`space-y-2 px-4 py-2 ${GRID}`}>
                    <span role="cell" className="text-sm font-medium">
                      {r.label}
                      {r.changed && <span className="ml-2 text-xs font-normal text-warning-ink">changed</span>}
                    </span>
                    <div className="flex items-center gap-4 sm:contents">
                      <span role="cell" className="flex flex-col text-xs text-muted">
                        <span className="sm:sr-only">This store</span>
                        {r.scope === 'org' ? (
                          <span>works everywhere</span>
                        ) : (
                          <Switch on={r.personHere} label={`${r.label} at this store`} onToggle={() => toggle(r, 'here')} blockedBecause={hereBlockedBecause ?? blockedBecause} busy={busy} />
                        )}
                      </span>
                      <span role="cell" className="flex flex-col text-xs text-muted">
                        <span className="sm:sr-only">All stores</span>
                        {r.scope === 'store' && r.handGrantAllStores && r.personAllStores === true && r.jobAllStores === false && blockedBecause === null ? (
                          <form action={setPersonPermissionAction} className="w-full min-w-0 text-sm">
                            <input type="hidden" name="personId" value={personId} />
                            {storeId && <input type="hidden" name="storeId" value={storeId} />}
                            <input type="hidden" name="capability" value={r.capability} />
                            <input type="hidden" name="where" value="all" />
                            <input type="hidden" name="on" value="false" />
                            <input type="hidden" name="reason" value="" />
                            <ConfirmDestructive
                              tier="confirm"
                              label="Turn off for all stores"
                              shortLabel="Turn off"
                              consequence={`This takes ${r.label} away from this person at every store. It was given to them by hand, so turning it back on means giving it again.`}
                              toggle={{ name: `${r.label} at all stores`, face: <><SwitchTrack on /><span className="text-xs font-semibold max-sm:sr-only">On</span></>, className: 'inline-flex min-h-11 items-center gap-2 rounded-full !px-0' }}
                            />
                          </form>
                        ) : (
                          <Switch on={r.personAllStores === true} label={`${r.label} at all stores`} onToggle={() => toggle(r, 'all')} blockedBecause={blockedBecause} busy={busy} />
                        )}
                        {r.personAllStores === 'mixed' && <span>Some stores</span>}
                      </span>
                    </div>
                    <span role="cell" className="text-sm text-muted">
                      {r.sentence}
                    </span>
                    {isPending && pending && (
                      <div className="space-y-2 sm:col-span-4">
                        <FormGrid>
                          <Field size="L" label="Reason" hint="At least 8 characters. It goes in the activity log.">
                            <Input value={reason} onChange={(e) => setReason(e.target.value)} className="w-full" autoFocus />
                          </Field>
                        </FormGrid>
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button type="button" variant="secondary" icon={null} onClick={() => setPending(null)}>
                            Cancel
                          </Button>
                          <Button type="button" variant="primary" icon={null} disabled={busy || reason.trim().length < 8} onClick={() => send(pending, reason)}>
                            Save
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </details>
        );
      })}
    </div>
  );
}
