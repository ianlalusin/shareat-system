'use client';

import { Button, Textarea } from '@/components/ui';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { acceptChecklistAction, sendBackChecklistAction } from './actions';
import { useDraft } from './use-draft';
import { useSend } from './use-send';

export interface ReviewItem {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
  readonly fileId: string | null;
}

interface Draft {
  note: string;
  redo: Record<string, boolean>;
}

const EMPTY: Draft = { note: '', redo: {} };

export function ReviewForm({ draftKey, storeId, reportId, items }: { draftKey: string; storeId: string; reportId: string; items: readonly ReviewItem[] }) {
  const { value: draft, update, clear } = useDraft<Draft>(draftKey, EMPTY);
  const { run, pending, error } = useSend();

  return (
    <div className="space-y-4">
      <ul className="divide-y divide-surface-border rounded-[20px] border border-surface-border bg-surface">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-4 px-4 py-2">
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm text-ink">{item.text}</p>
              <p className={`text-xs ${item.done ? 'text-muted' : 'font-semibold text-danger'}`}>{item.done ? 'Done' : 'Not done'}</p>
            </div>
            {item.fileId ? <PhotoThumb purpose="checklist_photo" label={`Photo of ${item.text}`} existing={{ fileId: item.fileId, kind: 'image' }} /> : null}
            <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-6 w-6 accent-ink"
                aria-label={`Redo ${item.text}`}
                checked={draft.redo[item.id] ?? false}
                onChange={(e) => update((d) => ({ ...d, redo: { ...d.redo, [item.id]: e.target.checked } }))}
              />
              Redo
            </label>
          </li>
        ))}
      </ul>
      <label className="block text-sm">
        Note
        <Textarea value={draft.note} maxLength={500} rows={2} className="mt-1 block w-full" onChange={(e) => update((d) => ({ ...d, note: e.target.value }))} />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" disabled={pending} onClick={() => run(() => acceptChecklistAction({ reportId, storeId }), clear)}>
          Accept
        </Button>
        <Button
          type="button"
          icon={null}
          disabled={pending}
          onClick={() => run(() => sendBackChecklistAction({ reportId, storeId, note: draft.note, itemIds: items.filter((i) => draft.redo[i.id]).map((i) => i.id) }), clear)}
        >
          Send back
        </Button>
      </div>
    </div>
  );
}
