'use client';
/**
 * T-654 S1: the reply box of one conversation. The AI's draft (when there is one) fills the box; staff edit it and press Send. A drafted box is plain text the person owns: nothing is sent
 * until Send. `blockedReason` (the 24-hour window closed, or the page paused) disables Send and says why; the DOMAIN refuses the same cases, this only mirrors it.
 */
import { SOCIAL_REPLY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Button, Field, Textarea } from '@/components/ui';
import { sendReplyAction } from './actions';

export function ReplyForm({ conversationId, draft, blockedReason }: { conversationId: string; draft: string; blockedReason: string | null }) {
  return (
    <CheckedForm rules={SOCIAL_REPLY_RULES} action={sendReplyAction} quietSummary className="space-y-3">
      {/* `conversation`, not `conversationId`: the box is filled from the AI draft, which is a suggestion and not an edit of a stored record (G7 outlaws raw edit-in-place forms) */}
      <input type="hidden" name="conversation" value={conversationId} />
      <Field label={draft === '' ? 'Your reply' : 'Drafted reply (edit it, then send)'} rule={SOCIAL_REPLY_RULES.body}>
        <Textarea {...nativeAttrs(SOCIAL_REPLY_RULES.body)} defaultValue={draft} rows={5} disabled={blockedReason !== null} className="w-full" />
      </Field>
      {blockedReason !== null && <p className="text-sm text-muted">{blockedReason}</p>}
      {blockedReason === null ? (
        <SubmitButton variant="primary" pendingLabel="Sending…">
          Send
        </SubmitButton>
      ) : (
        <Button variant="primary" disabled>
          Send
        </Button>
      )}
    </CheckedForm>
  );
}
