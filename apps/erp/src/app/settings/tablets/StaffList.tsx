'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { STAFF_PIN_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { Badge, DialogActions, Field, FormModal, Input } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';
import { issuePinAction } from '../../staff/actions';
import { clearLockAction } from '../../admin/pos-tablets/actions';
import { STAFF_FILTERS, filterCounts, filterStaff, type StaffFilter } from './staff-filter';
import type { StaffRowView } from './lib';

/**
 * "Who can sign in here", compact (Ian, 1 Dec 2026 - standing rule: compact UI, no white space). One short row per person, thin dividers, no card per
 * person; a search box and three filter chips above; the list scrolls inside the card, so 20 or 200 staff never make the page long.
 * Plain words only; every button, chip and input is at least 44 px tall (min-h-11); a state is a word and a mark, never colour alone.
 */
const PAGE = '/settings/tablets';
const BTN = 'min-h-11';
const NOTE_INDENT = 'pl-[52px]'; // spacing-ok: lines up under the name, past the avatar

function LockPill() {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-danger-surface px-2 py-0.5 text-xs font-semibold text-danger">
      <ActionIcon name="lock" size={12} />
      Manager PIN locked
    </span>
  );
}

function StaffRow({ s, storeId, canClear, viewerId }: { s: StaffRowView; storeId: string; canClear: boolean; viewerId: string }) {
  const mayClear = canClear && s.personId !== viewerId;
  return (
    <li data-staff className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-surface-border py-2 last:border-b-0">
      <p className="w-10 shrink-0 text-center text-lg font-semibold tabular-nums text-ink" aria-label={s.employeeId ? `Employee ID ${s.employeeId}` : 'No Employee ID'}>
        {s.employeeId ?? '–'}
      </p>
      <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="truncate text-sm font-semibold text-ink">{s.name}</span>
        {s.jobs.map((j) => (
          <Badge key={j} tone="info" label={j} />
        ))}
        {s.employeeId === null ? <span className="text-xs text-muted">Signs in with Manager sign-in (email).</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {s.status === 'ready' ? <Badge tone="success" label="Ready" className="whitespace-nowrap shrink-0" /> : null}
        {s.status === 'no_pin' ? <Badge tone="warning" label="No PIN yet" className="whitespace-nowrap shrink-0" /> : null}
        {s.status === 'cannot' ? <Badge tone="warning" label="Cannot use the POS" className="whitespace-nowrap shrink-0" /> : null}
        {s.locked.capped ? <LockPill /> : null}
        {s.status === 'no_pin' ? (
          <FormModal trigger="Issue PIN" title={`Issue a PIN for ${s.name}`} size="md" triggerVariant="secondary" triggerClassName={BTN}>
            <CheckedForm rules={STAFF_PIN_RULES} action={issuePinAction} className="space-y-4 text-sm">
              <input type="hidden" name="employmentId" value={s.employmentId} />
              <input type="hidden" name="returnTo" value={PAGE} />
              <Field label="PIN (6 digits)" rule={STAFF_PIN_RULES.pin} width="short">
                <Input {...nativeAttrs(STAFF_PIN_RULES.pin)} placeholder="000000" className="font-mono" />
              </Field>
              <DialogActions>
                <SubmitButton variant="primary">
                  Issue PIN
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        ) : null}
        {s.status === 'cannot' ? (
          <Link href={`/staff/${s.employmentId}`} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-2">
            Open staff page
          </Link>
        ) : null}
        {s.locked.capped && mayClear ? (
          <form action={clearLockAction}>
            <input type="hidden" name="personId" value={s.personId} />
            <input type="hidden" name="storeId" value={storeId} />
            <SubmitButton variant="primary" className="min-h-11" title="Clear the lock" aria-label="Clear the lock">Clear</SubmitButton>
          </form>
        ) : null}
      </div>
      {s.status === 'cannot' ? <p className={`w-full ${NOTE_INDENT} text-xs text-muted`}>Their position does not allow it.</p> : null}
      {s.locked.capped ? (
        <p data-locked className={`w-full ${NOTE_INDENT} text-xs text-danger`}>
          Five wrong manager PINs on {s.locked.cappedAt ? formatBusinessDateTime(s.locked.cappedAt) : 'earlier today'}. It lifts by itself after 24 hours.
          {mayClear ? '' : ' An administrator can clear it.'}
        </p>
      ) : null}
    </li>
  );
}

export function StaffList({ staff, storeId, storeName, canClear, viewerId }: { staff: StaffRowView[]; storeId: string; storeName: string; canClear: boolean; viewerId: string }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StaffFilter>('all');
  const counts = filterCounts(staff, query);
  const shown = filterStaff(staff, query, filter);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label={`Search staff at ${storeName}`}
          placeholder="Search by name or Employee ID"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
          className="min-w-0 flex-1 basis-48"
        />
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {STAFF_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              data-filter={f.key}
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-2 text-sm font-medium ${filter === f.key ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink'}`}
            >
              {f.label}
              <span className="tabular-nums opacity-80">{counts[f.key]}</span>
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <p data-no-match className="py-2 text-sm text-muted">
          No one matches.
        </p>
      ) : (
        <ul data-staff-list className="max-h-96 overflow-y-auto rounded-lg border border-surface-border px-4">
          {shown.map((s) => (
            <StaffRow key={s.employmentId} s={s} storeId={storeId} canClear={canClear} viewerId={viewerId} />
          ))}
        </ul>
      )}
    </div>
  );
}
