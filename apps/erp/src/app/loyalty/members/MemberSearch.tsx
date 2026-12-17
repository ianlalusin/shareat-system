'use client';

import { useState, useTransition } from 'react';
import { Banner, Button, DataTable, Field, FormGrid, Input, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { searchMembersAction, type SearchResult } from './actions';

// The row type comes through the server-action file: the bare domain barrel may not be imported from a client file (client-bundle-boundary).
type MemberListItem = Extract<SearchResult, { ok: true }>['rows'][number];

const day = (d: Date | string): string => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

const columns: DataColumn<MemberListItem>[] = [
  {
    key: 'name',
    header: 'Member',
    cell: (m) => (
      <a className={NAV_LINK} href={`/loyalty/members/${m.id}`}>
        {m.name}
      </a>
    ),
    sortValue: (m) => m.name,
  },
  { key: 'phone', header: 'Phone', cell: (m) => m.phone, sortValue: (m) => m.phone },
  { key: 'balance', header: 'Points', numeric: true, cell: (m) => m.balance.toLocaleString('en-PH'), sortValue: (m) => m.balance },
  { key: 'held', header: 'Held', numeric: true, cell: (m) => m.held.toLocaleString('en-PH'), sortValue: (m) => m.held },
  { key: 'last', header: 'Last active', cell: (m) => day(m.lastActivityAt), sortValue: (m) => new Date(m.lastActivityAt).getTime() },
];

/**
 * Member search (T-734 S2). The phone or name is sent by a server action (a POST), never put in the address, so a phone number does not land in the browser history, the server log
 * or a referrer. The list starts as the most recently active members.
 */
export function MemberSearch({ initial }: { initial: MemberListItem[] }) {
  const [rows, setRows] = useState<MemberListItem[]>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const q = String(new FormData(e.currentTarget).get('q') ?? '');
          start(async () => {
            const r = await searchMembersAction(q);
            if (r.ok) {
              setRows(r.rows);
              setError(null);
            } else setError(r.error);
          });
        }}
      >
        <FormGrid>
          <Field label="Phone or name" width="name">
            <Input name="q" defaultValue="" autoComplete="off" />
          </Field>
        </FormGrid>
        <Button type="submit" variant="secondary" icon={null} disabled={pending}>
          Search
        </Button>
      </form>
      {error ? <Banner tone="error">{error}</Banner> : null}
      <DataTable label="Loyalty members" columns={columns} rows={rows} rowKey={(m) => m.id} emptyWords="No members match." noun="members" pagePrefix="lmb" />
    </>
  );
}
