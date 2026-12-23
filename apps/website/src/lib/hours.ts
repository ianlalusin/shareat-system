// Branch hours: parse the human strings in src/content/branches/*.md ("9:00 AM – 12:00 MN")
// into 24h values for schema.org openingHoursSpecification and the "open now" badge.
// Filipino conventions handled: "NN" = 12:00 noon, "MN" = 12:00 midnight.

export interface HoursRange {
  opens: string; // "09:00"
  closes: string; // "23:59" — midnight closes are expressed as 23:59 so the day never wraps
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

function to24h(token: string): string | null {
  const m = token.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM|NN|MN)$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ?? "00";
  const p = m[3].toUpperCase();
  if (p === "NN") h = 12;
  else if (p === "MN") return "23:59";
  else if (p === "AM") h = h === 12 ? 0 : h;
  else if (p === "PM") h = h === 12 ? 12 : h + 12;
  return `${String(h).padStart(2, "0")}:${min}`;
}

// "9:00 AM – 12:00 MN (Grab / Foodpanda)" → { opens: "09:00", closes: "23:59" }
export function parseHours(text: string | null | undefined): HoursRange | null {
  if (!text) return null;
  const core = text.replace(/\(.*?\)/g, "").trim();
  const parts = core.split(/\s*[–—-]\s*/);
  if (parts.length !== 2) return null;
  const opens = to24h(parts[0]);
  const closes = to24h(parts[1]);
  return opens && closes ? { opens, closes } : null;
}

// schema.org OpeningHoursSpecification. Every branch currently keeps the same hours
// seven days a week (unconfirmed by Ian as of 2026-09-25 — flip `days` per branch once
// he confirms). One entry covering all days is valid and compact.
export function openingHoursSpecification(range: HoursRange, days: readonly string[] = DAYS) {
  return {
    "@type": "OpeningHoursSpecification",
    dayOfWeek: days.map((d) => `https://schema.org/${d}`),
    opens: range.opens,
    closes: range.closes,
  };
}

// "open now" in Asia/Manila, evaluated in the browser or at build time.
export function isOpenNow(range: HoursRange, now = new Date()): boolean {
  const manila = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Manila" }));
  const cur = manila.getHours() * 60 + manila.getMinutes();
  const [oh, om] = range.opens.split(":").map(Number);
  const [ch, cm] = range.closes.split(":").map(Number);
  const open = oh * 60 + om;
  const close = ch * 60 + cm;
  return close > open ? cur >= open && cur < close : cur >= open || cur < close;
}

// "0968 231 1015" / "+639954560926" → "+639682311015" for schema.org telephone.
export function toE164(phone: string | null | undefined): string | undefined {
  if (!phone) return undefined;
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("63") && digits.length === 12) return `+${digits}`;
  if (digits.startsWith("0") && digits.length === 11) return `+63${digits.slice(1)}`;
  return digits.length >= 7 ? `+${digits}` : undefined;
}

// "09:00" -> 540. Used by the "Open now" badge, which compares against Manila time in the browser.
export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
