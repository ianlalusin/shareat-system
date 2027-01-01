'use client';

import { useState } from 'react';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { DialogActions, Field, FormModal, Textarea } from '@/components/ui';
import { isNavigating } from '@/lib/action-failure';
import { editBatchTermsAction } from '../actions';
import { TERMS_NOTE } from '../IssueForm';

/** The one thing of an issued batch that may change: its terms. A refused save keeps what was typed. */
export function TermsEditor({ batchId, terms }: { batchId: string; terms: string }) {
  return (
    <FormModal trigger="Edit terms" triggerVariant="secondary" title="Edit terms" description="Cards already printed keep the old terms." size="md">
      <TermsFields batchId={batchId} terms={terms} />
    </FormModal>
  );
}

function TermsFields({ batchId, terms }: { batchId: string; terms: string }) {
  const [text, setText] = useState(terms);
  const [error, setError] = useState<string | null>(null);
  const save = async (fd: FormData) => {
    setError(null);
    const r = await editBatchTermsAction(fd);
    if (!isNavigating(r)) setError(r.error);
  };
  return (
    <form action={save} onReset={(e) => e.preventDefault()} className="space-y-4 text-sm">
      <input type="hidden" name="batchId" value={batchId} />
      <Field label="Terms" size="L" note={TERMS_NOTE}>
        <Textarea name="terms" rows={8} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} className="w-full" />
      </Field>
      {error ? <p role="alert" className="font-semibold text-danger">{error}</p> : null}
      <DialogActions>
        <SubmitButton variant="primary">Save</SubmitButton>
      </DialogActions>
    </form>
  );
}
