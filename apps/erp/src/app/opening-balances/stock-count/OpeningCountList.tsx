'use client';

import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CountList, type CountListProps, type CountListRow } from '@/components/stock-count/CountList';
import { SaveAll } from '@/components/stock-count/SaveAll';
import { peso } from '@/lib/format';
import { lockOpeningCountAction, previewOpeningLockAction, saveOpeningBoxAction } from '../actions';

export function OpeningCountList({
  storeId,
  roomId,
  roomName,
  rows,
  readAt,
  mode,
  countedValue,
}: {
  readonly storeId: string;
  readonly roomId: string;
  readonly roomName: string;
  readonly rows: readonly CountListRow[];
  readonly readAt: number;
  readonly mode: CountListProps['mode'];
  readonly countedValue: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState({ readAt, total: countedValue });
  const total = readAt > value.readAt ? countedValue : value.total;
  const scope = `opening:${storeId}`;

  const send = useCallback(
    async (itemId: string, values: readonly string[], changed: readonly boolean[]) => {
      const result = await saveOpeningBoxAction({ storeId, locationId: roomId, itemId, quantity: values[0]!, unitCost: values[1] ?? '', costChanged: changed[1] === true });
      if (result.total !== undefined) setValue({ readAt: result.at!, total: result.total });
      return result;
    },
    [storeId, roomId],
  );

  return (
    <CountList
      scope={scope}
      roomId={roomId}
      roomName={roomName}
      rows={rows}
      readAt={readAt}
      withCost
      mode={mode}
      send={send}
      summary={
        <p className="text-sm text-muted">
          Whole store (all rooms), at cost: <span className="font-mono font-semibold tabular-nums text-ink">{peso(Number(total))}</span>
        </p>
      }
      actions={
        mode === 'edit' ? (
          <SaveAll scope={scope} preview={() => previewOpeningLockAction(storeId)} commit={(keys) => lockOpeningCountAction(storeId, keys)} onDone={() => router.refresh()}>
            This locks the count of the whole store.
          </SaveAll>
        ) : null
      }
    />
  );
}
