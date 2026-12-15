'use client';

/**
 * T-511 S4 - the drop zone of /channel-settlements/upload. Sends the chosen files to the server action and shows one line per file:
 * what it was, which store, how many days were staged, any warnings, or the plain sentence saying why it was refused. Holds no data of its own.
 */
import { useState, type FormEvent } from 'react';
import { Banner, Button } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { CsvFileInput } from '@/components/upload/CsvFileInput';
import { settlementBatchProblem } from '@shareat/domain/files/limits';
import { uploadSettlementFilesAction, type UploadReport } from './actions';

/** Each file is up to 3 MB and a batch travels in one request, so a batch stays small. */
const MAX_FILES_PER_BATCH = 6;

export function UploadForm() {
  const [report, setReport] = useState<UploadReport | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    if (formData.getAll('files').length > MAX_FILES_PER_BATCH) {
      setReport({ ok: false, error: `Choose at most ${MAX_FILES_PER_BATCH} files at a time. Upload the rest in a second go.` });
      return;
    }
    const tooBig = settlementBatchProblem(formData.getAll('files').flatMap((f) => (f instanceof File ? [f.size] : [])));
    if (tooBig) {
      setReport({ ok: false, error: tooBig });
      return;
    }
    setPending(true);
    try {
      const r = await uploadSettlementFilesAction(formData);
      if (!isNavigating(r)) setReport(r);
    } catch (err) {
      // The size hint only when the failure is about size (Next's "Body exceeded ... limit"); production may mask the text, then the plain sentence stands.
      const aboutSize = err instanceof Error && /exceeded|too large|payload|size limit/i.test(err.message);
      setReport({ ok: false, error: `${actionFailureSentence(err)}${aboutSize ? ' Each file may be up to 3 MB and a batch about 20 MB; try fewer files at a time.' : ''}` });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-4">
        <CsvFileInput name="files" label="Grab CSV files and Foodpanda zips" accept=".csv,.zip,text/csv,application/zip" multiple />
        <Button type="submit" variant="primary" disabled={pending}>
          Upload the files
        </Button>
        {pending ? <span role="status" className="text-sm">Reading the files…</span> : null}
      </form>
      {report && !report.ok ? <Banner tone="error">{report.error}</Banner> : null}
      {report && report.ok ? (
        <ul className="space-y-2" aria-label="Result of each file">
          {report.lines.map((l, i) => (
            <li key={`${l.name}-${i}`} className="space-y-1">
              <Banner tone={l.ok ? 'success' : 'error'}>
                <strong>{l.name}</strong>: {l.message}
              </Banner>
              {l.warnings.map((w) => (
                <p key={w} className="pl-4 text-sm">
                  {w}
                </p>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
