'use client';

/**
 * "Save all" (T-783): finish the unsaved boxes, show which blanks will become 0, then lock the count. The server works the blanks out
 * again when it locks; a different list comes back here to be read.
 */
import { useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions } from '@/components/ui';
import { actionFailureSentence, SERVER_FAILED_SENTENCE } from '@/lib/action-failure';
import { flushDrafts } from './draft-row';

export interface Blank {
  readonly key: string;
  readonly label: string;
}

export interface BlanksAnswer {
  readonly ok: boolean;
  readonly reason?: string;
  readonly counted?: number;
  readonly blanks?: readonly Blank[];
}

export interface SaveAllProps {
  readonly scope: string;
  readonly preview: () => Promise<BlanksAnswer>;
  readonly commit: (keys: string[]) => Promise<BlanksAnswer>;
  /** After a lock that did not navigate away. */
  readonly onDone?: () => void;
  /** What saving does, for the dialog. */
  readonly children: ReactNode;
}

const isRedirect = (e: unknown) => String((e as { digest?: unknown } | null)?.digest ?? '').startsWith('NEXT_REDIRECT');

export function SaveAll({ scope, preview, commit, onDone, children }: SaveAllProps) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [asked, setAsked] = useState<{ counted: number; blanks: readonly Blank[]; reason?: string } | null>(null);

  async function run(step: () => Promise<void>): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      await step();
    } catch (e) {
      // A redirect is the save landing: the router is already on its way.
      if (!isRedirect(e)) setMessage(actionFailureSentence(e));
    }
    setBusy(false);
  }

  const open = () =>
    run(async () => {
      const failed = await flushDrafts(scope);
      if (failed.length > 0) {
        setMessage(`Not saved yet: ${failed.join(', ')}.`);
        return;
      }
      const answer = await preview();
      if (!answer.ok) setMessage(answer.reason ?? SERVER_FAILED_SENTENCE);
      else setAsked({ counted: answer.counted ?? 0, blanks: answer.blanks ?? [] });
    });

  const confirm = () =>
    run(async () => {
      const failed = await flushDrafts(scope);
      if (failed.length > 0) {
        setAsked(null);
        setMessage(`Not saved yet: ${failed.join(', ')}.`);
        return;
      }
      const answer = await commit(asked!.blanks.map((b) => b.key));
      if (answer.ok) {
        setAsked(null);
        onDone?.();
      } else if (answer.blanks) {
        setAsked({ counted: answer.counted ?? 0, blanks: answer.blanks, reason: answer.reason });
      } else {
        setAsked(null);
        setMessage(answer.reason ?? SERVER_FAILED_SENTENCE);
      }
    });

  return (
    <>
      <Button type="button" variant="primary" disabled={busy} onClick={open}>
        Save all
      </Button>
      {message && (
        <p role="alert" className="w-full text-sm text-danger">
          {message}
        </p>
      )}
      <Dialog open={asked !== null} onClose={() => setAsked(null)} title="Save all">
        {asked && (
          <div className="space-y-4 text-sm">
            {asked.reason && (
              <p role="alert" className="text-danger">
                {asked.reason}
              </p>
            )}
            <p>
              <strong>{asked.counted}</strong> counted. {children}
            </p>
            {asked.blanks.length > 0 ? (
              <>
                <p>
                  {asked.blanks.length} blank, saved as <strong>0</strong>:
                </p>
                <ul aria-label="Saved as 0" className="list-disc pl-4">
                  {asked.blanks.map((b) => (
                    <li key={b.key}>{b.label}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>No blank item needs a 0.</p>
            )}
            <DialogActions>
              <Button type="button" variant="secondary" icon={null} onClick={() => setAsked(null)}>
                Back
              </Button>
              <Button type="button" variant="primary" disabled={busy} onClick={confirm}>
                Save all
              </Button>
            </DialogActions>
          </div>
        )}
      </Dialog>
    </>
  );
}
