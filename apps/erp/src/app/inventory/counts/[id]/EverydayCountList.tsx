'use client';

import { useCallback } from 'react';
import { CountList, type CountListRow } from '@/components/stock-count/CountList';
import { SaveAll } from '@/components/stock-count/SaveAll';
import { previewCountSaveAction, saveAllCountAction, saveCountBoxAction } from '../actions';

export function EverydayCountList({
  sessionId,
  roomId,
  roomName,
  rows,
  readAt,
  editable,
  maySaveAll,
}: {
  readonly sessionId: string;
  readonly roomId: string;
  readonly roomName: string;
  readonly rows: readonly CountListRow[];
  readonly readAt: number;
  readonly editable: boolean;
  readonly maySaveAll: boolean;
}) {
  const scope = `count:${sessionId}`;
  const send = useCallback(
    (itemId: string, values: readonly string[]) => saveCountBoxAction({ sessionId, itemId, locationId: roomId, quantity: values[0]! }),
    [sessionId, roomId],
  );
  return (
    <CountList
      scope={scope}
      roomId={roomId}
      roomName={roomName}
      rows={rows}
      readAt={readAt}
      withCost={false}
      mode={editable ? 'edit' : 'text'}
      send={send}
      actions={
        maySaveAll ? (
          <SaveAll scope={scope} preview={() => previewCountSaveAction(sessionId)} commit={(keys) => saveAllCountAction(sessionId, keys)}>
            Saving posts the differences and unfreezes the rooms.
          </SaveAll>
        ) : (
          <p className="text-sm text-muted">A manager saves the count.</p>
        )
      }
    />
  );
}
