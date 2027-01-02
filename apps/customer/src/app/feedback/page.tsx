'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, X } from 'lucide-react';
import { RequireSession } from '@/components/app-shell';
import { Button, buttonClass, ErrorLine, SkeletonRows, Stars } from '@/components/ui';
import { useCustomerData, useSession } from '@/data/provider';
import type { FeedbackOutcome } from '@/data/types';
import { MOTION } from '@/lib/motion';
import { useOnline } from '@/lib/use-online';

/** The same limit as the database (T-731): a note up to 1000 letters. The name field is gone (mockup); the API still accepts one. */
const SUGGESTION_MAX = 1000;

type Done = FeedbackOutcome & { rating: number };

/** Only an https link is ever offered, whatever the server sent. */
const safeLink = (url: string | null): string | null => (url !== null && /^https:\/\/\S+$/.test(url) ? url : null);

/** The word under the stars. */
const WORD = ['', 'Poor', 'Fair', 'Okay', 'Good', 'Great'] as const;

/**
 * T-738 rule 11 - after sending. The Google link is offered at EVERY rating (the server returns it whenever the store has one); the split is on whether the manager was alerted (the server's call: 1-2 stars),
 * never on a rating number written here. `already` = this phone sent one earlier for the visit.
 */
function ThankYou({ done, already, onClose }: { done: Done; already: boolean; onClose: () => void }) {
  const link = safeLink(done.googleReviewUrl);
  const sorry = done.managerAlerted;
  return (
    <div className={`flex flex-col items-center gap-2 px-4 py-8 text-center ${MOTION.sheetUp}`}>
      <div className={`flex h-16 w-16 items-center justify-center rounded-full bg-ok text-primary-foreground ${MOTION.checkPop}`} aria-hidden="true">
        <Check className="h-8 w-8" />
      </div>
      <p className="font-display text-2xl font-bold">{already ? "You've already told us" : sorry ? 'Sorry about that.' : 'Thank you.'}</p>
      <p className="max-w-[32ch] text-sm text-muted-foreground">
        {already
          ? 'One review per phone per visit. Thank you. Someone else at the table can still send theirs.'
          : sorry
            ? 'A manager has been told and may come to your table. You can also review us on Google.'
            : 'Glad you enjoyed it. A Google review helps us a lot, if you have a minute.'}
      </p>
      {link ? (
        <a
          href={link}
          target="_blank"
          rel="noreferrer"
          title="Leave us a Google review"
          className={`${buttonClass('primary', 'mt-2 w-full')} ${MOTION.fadeIn}`}
        >
          Google review
        </a>
      ) : null}
      <Button variant="ghost" className="w-full" title="Back to your table" onClick={onClose}>
        {link ? 'No thanks' : 'Done'}
      </Button>
    </div>
  );
}

function FeedbackScreen() {
  const data = useCustomerData();
  const router = useRouter();
  const online = useOnline();
  const { session, finished, markFinishedRated } = useSession();
  const active = session ?? finished;
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  const [already, setAlready] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  // null = still asking whether this phone already sent one for the visit (one per phone).
  const [checked, setChecked] = useState(false);

  const sessionId = active?.sessionId;
  const participantId = active?.participantId;
  useEffect(() => {
    if (!sessionId || !participantId) return;
    let live = true;
    void data.getFeedbackState(sessionId, participantId).then((r) => {
      if (!live) return;
      if (r.ok && r.value.sent && r.value.rating !== null) {
        setAlready(true);
        setDone({ rating: r.value.rating, managerAlerted: r.value.outcome?.managerAlerted ?? false, googleReviewUrl: r.value.outcome?.googleReviewUrl ?? null });
        if (!session) markFinishedRated();
      }
      setChecked(true);
    });
    return () => {
      live = false;
    };
  }, [data, sessionId, participantId, session, markFinishedRated]);

  async function send() {
    if (!active || busy) return;
    if (rating < 1) {
      setError('Please choose 1 to 5 stars.');
      return;
    }
    setBusy(true);
    setError(null);
    const r = await data.submitFeedback(active.sessionId, active.participantId, rating, text.trim(), undefined);
    setBusy(false);
    if (r.ok) {
      setDone({ ...r.value, rating });
      if (!session) markFinishedRated();
    } else {
      setError(r.reason);
      if (!session && r.ended) markFinishedRated();
    }
  }

  if (done) return <ThankYou done={done} already={already} onClose={() => router.push(session ? '/menu' : '/')} />;
  if (!checked) return <SkeletonRows rows={2} label="One moment" />;

  return (
    <div className={MOTION.sheetUp}>
      <div className="flex min-h-14 items-center justify-between gap-2 pb-2">
        <h2 className="font-display text-2xl font-bold leading-tight">How was tonight?</h2>
        <button type="button" aria-label="Close" title="Close" onClick={() => router.push('/menu')} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      <p className="text-sm text-muted-foreground">Tap a star. One review per phone per visit.</p>
      <div className="mt-4">
        <Stars big value={rating} onChange={setRating} disabled={busy} />
        <p aria-live="polite" className="mt-2 min-h-6 text-center text-sm font-semibold text-muted-foreground">
          {WORD[rating]}
        </p>
      </div>
      <label className="mt-4 block text-sm font-semibold">
        Anything we should know? <span className="font-normal text-muted-foreground">(optional)</span>
        <textarea
          value={text}
          maxLength={SUGGESTION_MAX}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          placeholder="Tell us what went well or what to fix"
          className="mt-2 w-full rounded-2xl border-2 border-border bg-card p-4 text-base focus:border-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      {error ? (
        <div className="mt-4">
          <ErrorLine>{error}</ErrorLine>
        </div>
      ) : null}
      <Button className="mt-4 w-full" title={online ? 'Send your feedback' : 'Send when you are back online'} onClick={() => void send()} disabled={busy || !online}>
        {busy ? 'Sending...' : online ? 'Send' : 'Send online'}
      </Button>
    </div>
  );
}

function FeedbackGate() {
  const { session, finished, ready } = useSession();
  if (!ready) return <SkeletonRows rows={3} label="Loading" />;
  if (session || finished) return <FeedbackScreen />;
  return (
    <RequireSession>
      <FeedbackScreen />
    </RequireSession>
  );
}

export default function Page() {
  return <FeedbackGate />;
}
