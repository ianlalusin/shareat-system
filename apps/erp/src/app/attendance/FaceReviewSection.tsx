import { formatBusinessDateTime } from '@shareat/core/datetime';
import type { FaceReviewItem } from '@shareat/domain';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, Select } from '@/components/ui';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { approveFacePunchAction, rejectFacePunchAction } from './face-review-actions';
import { REJECT_REASONS } from './face-review-reasons';

/**
 * The camera clock-ins a manager checks, above the roster on `/attendance`. T-659 S3. Spec: C:/shareat/659-spec.md S3.1.
 *
 * Each row: the punch photo (a lock tile: opening it is one audited view through `/files/[fileId]`, a 60-second link), who, when, ONE word about the match, and Approve / Reject.
 * No enrolment picture is shown because enrolment keeps none (only the numbers); nothing here holds a URL. The word is never a score. A person's own punch is shown and never decided by them.
 * Reject means the punch does not count for pay, and the button says so.
 */
const WORD: Record<FaceReviewItem['verdict'], { tone: 'warning' | 'info'; label: string; why: string }> = {
  flagged: { tone: 'warning', label: 'Check this photo', why: 'The face did not match the enrolled face well enough.' },
  no_face: { tone: 'warning', label: 'ID and PIN only', why: 'No face check was done: the person used their Employee ID and PIN, or the camera did not find a face.' },
  override: { tone: 'info', label: 'Manager override', why: 'A manager typed their own code instead of using the camera.' },
};

function Row({ item, storeId }: { item: FaceReviewItem; storeId: string }) {
  const word = WORD[item.verdict];
  const decided = item.outcome !== null;
  return (
    <li className="flex flex-col gap-4 rounded-[20px] border border-surface-border p-4 sm:flex-row">
      <div className="flex w-28 shrink-0 flex-col items-center gap-2 text-center text-xs text-muted">
        {item.photoFileId ? (
          // The shared, guarded thumbnail: a lock tile until opened, then the full-size view, which is ONE audited view per open (`/files/[fileId]`).
          <PhotoThumb purpose="punch_photo" label={`Clock-in photo of ${item.personName}`} existing={{ fileId: item.photoFileId, kind: 'image' }} size="md" />
        ) : (
          <div className="flex h-24 w-24 items-center justify-center rounded-[10px] border border-dashed border-surface-border p-2">No photo kept</div>
        )}
        <span>Clock-in photo</span>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-base font-semibold">{item.personName}</p>
          {item.staffCode && <span className="text-xs text-muted">{item.staffCode}</span>}
          <Badge tone={word.tone} label={word.label} />
          {decided && <Badge tone={item.outcome === 'approved' ? 'success' : 'danger'} label={item.outcome === 'approved' ? 'Approved' : 'Rejected: not paid'} />}
        </div>
        <p className="text-sm text-muted">
          Clocked {item.intent} · {formatBusinessDateTime(item.occurredAt)}. {word.why}
        </p>
        {decided && item.decidedByName && <p className="text-xs text-muted">Decided by {item.decidedByName}.</p>}
        {item.isOwn ? (
          <p className="text-sm text-muted">This is your own clock-in. Another manager decides it.</p>
        ) : (
          <div className="flex flex-wrap items-end gap-4">
            {item.outcome !== 'approved' && (
              <form action={approveFacePunchAction}>
                <input type="hidden" name="punchFaceId" value={item.id} />
                <input type="hidden" name="storeId" value={storeId} />
                <SubmitButton variant="primary" icon={null} className="min-h-11">
                  Approve
                </SubmitButton>
              </form>
            )}
            {item.outcome !== 'rejected' && (
              <form action={rejectFacePunchAction} className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <input type="hidden" name="punchFaceId" value={item.id} />
                <input type="hidden" name="storeId" value={storeId} />
                <label className="flex flex-col gap-2 text-xs uppercase tracking-wide text-neutral-500">
                  Reason to reject (it will not count for pay)
                  <Select name="reason" defaultValue="not_them" className="min-h-11">
                    {Object.entries(REJECT_REASONS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </label>
                <SubmitButton variant="secondary" icon={null} className="min-h-11">
                  Reject
                </SubmitButton>
              </form>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function FaceReviewSection({ items, storeId }: { items: FaceReviewItem[]; storeId: string }) {
  const waiting = items.filter((i) => i.outcome === null);
  const rest = items.filter((i) => i.outcome !== null);
  if (items.length === 0) return null;
  return (
    <section className="space-y-4" aria-labelledby="face-review-title">
      <h2 id="face-review-title" className="text-lg font-semibold">
        Camera clock-ins to check <span className="text-sm font-normal text-neutral-500">({waiting.length} waiting)</span>
      </h2>
      {waiting.length === 0 ? (
        <p className="rounded-[20px] border border-dashed border-surface-border p-4 text-center text-sm text-muted">Every camera clock-in of the last 30 days has been decided.</p>
      ) : (
        <ul className="space-y-2">
          {waiting.map((i) => (
            <Row key={i.id} item={i} storeId={storeId} />
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <details className="space-y-2">
          <summary className="min-h-11 cursor-pointer text-sm font-semibold">Decided and manager overrides ({rest.length})</summary>
          <ul className="space-y-2 pt-2">
            {rest.map((i) => (
              <Row key={i.id} item={i} storeId={storeId} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
