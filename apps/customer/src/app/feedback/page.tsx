'use client';

import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { RequireSession } from '@/components/app-shell';
import { Button, Card, ErrorLine, PageTitle, Stars } from '@/components/ui';
import { useCustomerData, useSession } from '@/data/provider';
import type { FeedbackOutcome } from '@/data/types';
import { MOTION } from '@/lib/motion';

/** The same limits as the database (T-731): a note up to 1000 letters, a name up to 80. */
const SUGGESTION_MAX = 1000;
const NAME_MAX = 80;

type Done = FeedbackOutcome & { rating: number };

/** Only an https link is ever offered, whatever the server sent. */
const safeLink = (url: string | null): string | null => (url !== null && /^https:\/\/\S+$/.test(url) ? url : null);

function ThankYou({ done }: { done: Done }) {
  const link = safeLink(done.googleReviewUrl);
  return (
    <Card className={`mt-4 space-y-4 text-center ${MOTION.sheetUp}`}>
      <div className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground ${MOTION.checkPop}`} aria-hidden="true">
        <Check className="h-8 w-8" />
      </div>
      <p className="text-lg font-bold">Thank you!</p>
      {done.managerAlerted ? <p className="text-sm">We are sorry about your visit. A manager has been told.</p> : null}
      {link ? (
        <div className={`space-y-2 ${MOTION.fadeIn}`}>
          <p className="text-sm">{done.rating >= 4 ? 'Glad you enjoyed it. Would you share it on Google?' : 'You can also review us on Google.'}</p>
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Leave us a Google review
          </a>
        </div>
      ) : null}
    </Card>
  );
}

function FeedbackScreen() {
  const data = useCustomerData();
  const { session } = useSession();
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  // null = still asking whether this phone already sent one for the visit (one per phone).
  const [checked, setChecked] = useState(false);

  const sessionId = session?.sessionId;
  const participantId = session?.participantId;
  useEffect(() => {
    if (!sessionId || !participantId) return;
    let live = true;
    void data.getFeedbackState(sessionId, participantId).then((r) => {
      if (!live) return;
      if (r.ok && r.value.sent && r.value.rating !== null) {
        setDone({ rating: r.value.rating, managerAlerted: r.value.outcome?.managerAlerted ?? false, googleReviewUrl: r.value.outcome?.googleReviewUrl ?? null });
      }
      setChecked(true);
    });
    return () => {
      live = false;
    };
  }, [data, sessionId, participantId]);

  async function send() {
    if (!session || busy) return;
    if (rating < 1) {
      setError('Please choose 1 to 5 stars.');
      return;
    }
    setBusy(true);
    setError(null);
    const r = await data.submitFeedback(session.sessionId, session.participantId, rating, text.trim(), name.trim() === '' ? undefined : name.trim());
    setBusy(false);
    if (r.ok) setDone({ ...r.value, rating });
    else setError(r.reason);
  }

  if (done) return <ThankYou done={done} />;
  if (!checked) return <p className="mt-4 text-center text-sm text-muted-foreground">One moment...</p>;

  return (
    <div className={MOTION.sheetUp}>
      <PageTitle hint="How was your visit today?">Feedback</PageTitle>
      <Card className="space-y-4">
        <Stars value={rating} onChange={setRating} disabled={busy} />
        <label className="block text-sm font-medium">
          Anything you want to tell us? (optional)
          <textarea
            value={text}
            maxLength={SUGGESTION_MAX}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            className="mt-1 w-full rounded-md border border-input bg-background p-3 text-base"
          />
        </label>
        <label className="block text-sm font-medium">
          Your name (optional)
          <input
            type="text"
            value={name}
            maxLength={NAME_MAX}
            autoComplete="given-name"
            onChange={(e) => setName(e.target.value)}
            className="mt-2 min-h-[44px] w-full rounded-md border border-input bg-background px-3 text-base"
          />
        </label>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <Button className="w-full" onClick={() => void send()} disabled={busy}>
          {busy ? 'Sending...' : 'Send feedback'}
        </Button>
      </Card>
    </div>
  );
}

export default function Page() {
  return (
    <RequireSession>
      <FeedbackScreen />
    </RequireSession>
  );
}
