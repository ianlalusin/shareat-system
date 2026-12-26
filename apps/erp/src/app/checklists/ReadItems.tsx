import { Badge } from '@/components/ui';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { StateTile } from './StateTile';

export function ReadItems({ items }: { items: ReadonlyArray<{ id: string; text: string; done: boolean | null; sentBack: boolean; fileId: string | null }> }) {
  if (items.length === 0) return null;
  return (
    <ul className="divide-y divide-surface-border rounded-[20px] border border-surface-border bg-surface">
      {items.map((item) => (
        <li key={item.id} className="flex min-h-11 items-center gap-4 px-4 py-2">
          {item.fileId ? (
            <PhotoThumb purpose="checklist_photo" label={`Photo of ${item.text}`} existing={{ fileId: item.fileId, kind: 'image' }} size="tile" />
          ) : (
            <StateTile state={item.sentBack ? 'sent-back' : item.done ? 'done' : item.done === null ? 'waiting' : 'not-done'} />
          )}
          <div className="min-w-0 flex-1 space-y-2">
            <p className="break-words text-sm text-ink">{item.text}</p>
            {item.sentBack || item.done !== null ? (
              <div className="flex flex-wrap items-center gap-2">
                {item.sentBack ? <Badge tone="warning" label="Sent back" /> : null}
                {item.done === null ? null : <Badge tone={item.done ? 'success' : 'danger'} label={item.done ? 'Done' : 'Not done'} />}
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
