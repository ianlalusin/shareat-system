// Dec 25, 2026, 00:00 Asia/Manila. PH has no DST, so this is a fixed UTC+8
// offset expressed directly in UTC (Dec 24 2026, 16:00 UTC).
export const CHRISTMAS_TARGET_UTC_MS = Date.UTC(2026, 11, 24, 16, 0, 0);

export interface CountdownParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  isPast: boolean;
}

export function getCountdownParts(now: number = Date.now()): CountdownParts {
  const diff = CHRISTMAS_TARGET_UTC_MS - now;
  if (diff <= 0) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, isPast: true };
  }
  let s = Math.floor(diff / 1000);
  const days = Math.floor(s / 86400);
  s -= days * 86400;
  const hours = Math.floor(s / 3600);
  s -= hours * 3600;
  const minutes = Math.floor(s / 60);
  s -= minutes * 60;
  const seconds = s;
  return { days, hours, minutes, seconds, isPast: false };
}
