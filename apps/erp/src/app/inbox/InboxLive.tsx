'use client';
/**
 * T-665 S0b - new customer messages appear without a reload. Mounted on /inbox and /inbox/[id]: polls /api/inbox/pulse every 10 s while the tab is visible (and at once when it
 * becomes visible or gains focus); when the newest customer-message time changes it calls `router.refresh()` (the server components re-render; no copy of the data lives here), plays a
 * short chime (only after the first click or key press: browsers refuse sound before that) and puts the count in the tab title: "(N) Inbox".
 * shortcut: polling every 10 s; upgrade to server-sent events or the Firestore mirror only if the request load shows up in the performance feed.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createPulsePoller, fetchPulseFromServer, titleFor } from './pulse-poller';

export const INBOX_POLL_MS = 10_000;

function chime(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
    osc.onended = () => void ctx.close();
  } catch {
    // no sound is not an error
  }
}

export function InboxLive() {
  const router = useRouter();
  useEffect(() => {
    const plainTitle = document.title;
    let interacted = false;
    const mark = () => {
      interacted = true;
    };
    window.addEventListener('pointerdown', mark, { once: true });
    window.addEventListener('keydown', mark, { once: true });
    const poller = createPulsePoller({
      fetchPulse: fetchPulseFromServer,
      intervalMs: INBOX_POLL_MS,
      isVisible: () => document.visibilityState === 'visible',
      onPulse: (p) => {
        document.title = titleFor(p.unanswered, plainTitle);
      },
      onChange: () => {
        router.refresh();
        if (interacted) chime();
      },
    });
    const wake = () => void poller.tick();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    poller.start();
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pointerdown', mark);
      window.removeEventListener('keydown', mark);
      document.title = plainTitle;
    };
  }, [router]);
  return null;
}
