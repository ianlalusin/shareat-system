'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { Button, DialogActions, Field, FormModal, Textarea } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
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
  const [saving, startSave] = useTransition();
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setError(null);
    startSave(async () => {
      try {
        const r = await editBatchTermsAction(fd);
        if (!isNavigating(r)) setError(r.error);
      } catch (err) {
        setError(actionFailureSentence(err));
      }
    });
  };
  return (
    <form onSubmit={save} className="space-y-4 text-sm">
      <input type="hidden" name="batchId" value={batchId} />
      <Field label="Terms" size="L" note={TERMS_NOTE}>
        <Textarea name="terms" rows={8} value={text} onChange={(e) => setText(e.target.value)} className="w-full" />
      </Field>
      {error ? <p role="alert" className="font-semibold text-danger">{error}</p> : null}
      <DialogActions>
        <Button type="submit" variant="primary" icon="save" disabled={saving}>Save</Button>
      </DialogActions>
    </form>
  );
}
