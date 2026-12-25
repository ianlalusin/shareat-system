'use client';

import { useCallback, useState } from 'react';
import { Button } from '@/components/ui';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import { resubmitChecklistAction, submitChecklistAction } from './actions';
import { useDraft } from './use-draft';
import { useSend } from './use-send';

export interface FillItem {
  readonly id: string;
  readonly text: string;
  readonly needsPhoto: boolean;
  readonly done: boolean;
  /** A photo already stored on a sent-back item. */
  readonly fileId: string | null;
}

export type FillTarget =
  | { readonly kind: 'new'; readonly templateId: string; readonly businessDate: string }
  | { readonly kind: 'fix'; readonly reportId: string };

interface Draft {
  reportId: string | null;
  done: Record<string, boolean>;
  files: Record<string, string>;
}

const EMPTY: Draft = { reportId: null, done: {}, files: {} };

export function FillForm({ draftKey, storeId, target, items }: { draftKey: string; storeId: string; target: FillTarget; items: readonly FillItem[] }) {
  const { value: draft, update, clear, ready } = useDraft<Draft>(draftKey, EMPTY);
  const { run, pending, error } = useSend();
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const onPhoto = useCallback(
    (itemId: string, fileId: string | undefined, uploading: boolean) => {
      setBusy((b) => (Boolean(b[itemId]) === uploading ? b : { ...b, [itemId]: uploading }));
      update((d) => {
        if (d.files[itemId] === fileId) return d;
        const files = { ...d.files };
        if (fileId) files[itemId] = fileId;
        else delete files[itemId];
        return { ...d, files };
      });
    },
    [update],
  );

  const isDone = (item: FillItem) => draft.done[item.id] ?? item.done;

  const send = () => {
    if (target.kind === 'new') {
      // One id for every retry, so a lost answer never makes a second report.
      const reportId = draft.reportId ?? crypto.randomUUID();
      update((d) => ({ ...d, reportId }));
      run(
        () =>
          submitChecklistAction({
            reportId,
            storeId,
            templateId: target.templateId,
            businessDate: target.businessDate,
            items: items.map((i) => ({ templateItemId: i.id, done: isDone(i), fileId: draft.files[i.id] ?? null })),
          }),
        clear,
      );
    } else {
      run(
        () =>
          resubmitChecklistAction({
            reportId: target.reportId,
            storeId,
            items: items.map((i) => ({ itemId: i.id, done: isDone(i), ...(draft.files[i.id] ? { fileId: draft.files[i.id] } : {}) })),
          }),
        clear,
      );
    }
  };

  return (
    <div className="space-y-4">
      <ul className="divide-y divide-surface-border rounded-[20px] border border-surface-border bg-surface">
        {items.map((item) => {
          const kept = draft.files[item.id] ?? item.fileId;
          return (
            <li key={item.id} className="px-4 py-2">
              <label className="flex min-h-11 cursor-pointer items-center gap-4 text-base text-ink">
                <input
                  type="checkbox"
                  className="h-6 w-6 shrink-0 accent-ink"
                  checked={isDone(item)}
                  onChange={(e) => update((d) => ({ ...d, done: { ...d.done, [item.id]: e.target.checked } }))}
                />
                <span className="min-w-0 break-words">{item.text}</span>
              </label>
              {item.needsPhoto ? (
                <div className="pb-2 pl-8">
                  <PhotoUpload
                    key={ready ? 'kept' : 'first'}
                    name={`photo-${item.id}`}
                    purpose="checklist_photo"
                    label={`Photo of ${item.text}`}
                    storeId={storeId}
                    existing={kept ? { fileId: kept, kind: 'image' } : undefined}
                    // Not before the kept copy is read, or an empty control would wipe it.
                    onFile={ready ? (fileId, uploading) => onPhoto(item.id, fileId === item.fileId ? undefined : fileId, uploading) : undefined}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="button" variant="primary" className="w-full sm:w-auto" disabled={pending || Object.values(busy).some(Boolean)} onClick={send}>
        {target.kind === 'new' ? 'Send' : 'Send again'}
      </Button>
    </div>
  );
}
